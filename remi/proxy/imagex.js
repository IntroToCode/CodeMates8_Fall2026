// Upload an image to Symphony's image store (Volcengine ImageX) the same way the
// Creative Studio web app does: ApplyImageUpload -> PUT/POST bytes -> CommitImageUpload.
// The Apply/Commit calls are signed AWS-SigV4 style with a short-lived STS token that
// the Studio backend hands out (see server.js). No secrets live in this file.
'use strict';
const crypto = require('crypto');

const HOST = process.env.SYMPHONY_IMAGEX_HOST || 'imagex-ap-singapore-1.bytevcloudapi.com';
// The web uploader signs with its logical region label; the gateway also accepts the
// physical one. Try both unless SYMPHONY_IMAGEX_REGION pins it.
const REGIONS = process.env.SYMPHONY_IMAGEX_REGION ? [process.env.SYMPHONY_IMAGEX_REGION] : ['ap-singapore-1', 'i18n', 'us-east-1'];
let REGION = REGIONS[0];
const SERVICE = 'imagex';
const SERVICE_ID = process.env.SYMPHONY_IMAGEX_SERVICE_ID || 'n2703mo9gi';
const CDN = 'https://p19-creative-tool-sg.tiktokcdn.com/';

// ---- helpers -------------------------------------------------------------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return ((c ^ 0xffffffff) >>> 0).toString(16).padStart(8, '0');
}
const sha256 = s => crypto.createHash('sha256').update(s).digest('hex');
const hmac = (k, s, enc) => crypto.createHmac('sha256', k).update(s).digest(enc);
const enc = s => encodeURIComponent(s).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
const canonicalQuery = q => Object.keys(q).sort().map(k => `${enc(k)}=${enc(String(q[k]))}`).join('&');

// AWS SigV4 for the Volcengine-compatible endpoint. Only host + x-amz-* headers are signed.
function sign({ method, query, body, creds }) {
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const date = amzDate.slice(0, 8);
  const payloadHash = sha256(body || '');
  const headers = {
    host: HOST,
    'x-amz-date': amzDate,
    'x-amz-security-token': creds.SessionToken,
    'x-amz-content-sha256': payloadHash,
  };
  const signedNames = Object.keys(headers).sort();
  const canonicalHeaders = signedNames.map(k => `${k}:${headers[k]}\n`).join('');
  const canonical = [method, '/', canonicalQuery(query), canonicalHeaders, signedNames.join(';'), payloadHash].join('\n');
  const scope = `${date}/${REGION}/${SERVICE}/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonical)].join('\n');
  let k = hmac('AWS4' + creds.SecretAccessKey, date);
  k = hmac(k, REGION); k = hmac(k, SERVICE); k = hmac(k, 'aws4_request');
  const signature = hmac(k, toSign, 'hex');
  headers.Authorization = `AWS4-HMAC-SHA256 Credential=${creds.AccessKeyId}/${scope}, SignedHeaders=${signedNames.join(';')}, Signature=${signature}`;
  delete headers.host; // fetch sets it
  return headers;
}

async function api(action, query, body, creds) {
  const q = Object.assign({ Action: action, Version: '2018-08-01', ServiceId: SERVICE_ID }, query);
  const method = body ? 'POST' : 'GET';
  const payload = body ? JSON.stringify(body) : '';
  const headers = sign({ method, query: q, body: payload, creds });
  if (body) headers['Content-Type'] = 'application/json';
  const res = await fetch(`https://${HOST}/?${canonicalQuery(q)}`, { method, headers, body: body ? payload : undefined });
  const json = await res.json().catch(() => ({}));
  const err = json.ResponseMetadata && json.ResponseMetadata.Error;
  if (!res.ok || err) {
    const msg = `${action} failed: ${res.status} ${err ? err.Code + ' ' + err.Message : JSON.stringify(json).slice(0, 300)}`;
    const i = REGIONS.indexOf(REGION);
    if (/sign|credential|auth/i.test(msg) && i >= 0 && i < REGIONS.length - 1) { REGION = REGIONS[i + 1]; return api(action, query, body, creds); }
    throw new Error(msg);
  }
  return json.Result;
}

/**
 * Upload image bytes and return the CDN URL Symphony accepts as an input image.
 * @param {Buffer} bytes
 * @param {object} creds  {AccessKeyId, SecretAccessKey, SessionToken} from /cue/upload/token
 */
async function uploadImage(bytes, creds) {
  const apply = await api('ApplyImageUpload', { FileSize: bytes.length }, null, creds);
  const addr = apply.UploadAddress;
  const store = addr.StoreInfos[0];
  const host = addr.UploadHosts[0];
  const put = await fetch(`https://${host}/upload/v1/${store.StoreUri}`, {
    method: 'POST',
    headers: { Authorization: store.Auth, 'Content-CRC32': crc32(bytes), 'Content-Type': 'application/octet-stream' },
    body: bytes,
  });
  if (!put.ok) throw new Error(`byte upload failed: ${put.status} ${(await put.text()).slice(0, 200)}`);
  const commit = await api('CommitImageUpload', {}, { SessionKey: addr.SessionKey }, creds);
  const r = Object.assign({}, commit.Results && commit.Results[0], commit.PluginResult && commit.PluginResult[0]);
  const uri = r.ImageUri || r.Uri;
  if (!uri) throw new Error('commit returned no image uri');
  return { uri, url: `${CDN}${uri}~tplv-${SERVICE_ID}-webp:1280:1280.image` };
}

module.exports = { uploadImage, crc32, sign, canonicalQuery };
