#!/usr/bin/env node
// Local proxy between the Remi page (localhost) and Symphony Creative Studio.
// It signs in as whatever Studio session you give it through SYMPHONY_COOKIE
// (an internal test account, never a real client) and exposes four routes:
//   GET  /health                 -> {ok, model}
//   POST /api/edit               {images:[dataURL...], prompt, model?} -> {draftId, taskId}
//   GET  /api/task?draftId=...   -> {status: 'running'|'done'|'failed', url}
//   GET  /api/fetch?url=...      -> bytes of a result image (CDN hosts only), so the page can draw it
// Nothing secret is written to disk. Run `node proxy/server.js` and paste the cookie when asked,
// or set SYMPHONY_COOKIE in the environment first.
'use strict';
const http = require('http');
const { URL } = require('url');
const { uploadImage } = require('./imagex');

const PORT = Number(process.env.SYMPHONY_PROXY_PORT || 8787);
let COOKIE = (process.env.SYMPHONY_COOKIE || '').trim();
const BFF = 'https://ads.tiktok.com/creative_bff_i18n/api/cue';
const QS = 'aid=585599&app_name=creative_aio_client&device_platform=web';
const DEFAULT_MODEL = process.env.SYMPHONY_IMAGE_MODEL || 'gemini'; // "Nano Banana" in the Studio UI; 'genai_seedream4.5' also works
const CDN_HOSTS = /(\.tiktokcdn\.com|\.tiktokcdn-us\.com|\.ibyteimg\.com|\.byteimg\.com)$/;

const cookieVal = name => (COOKIE.match(new RegExp('(?:^|;\\s*)' + name + '=([^;]*)')) || [])[1] || '';

function bffHeaders() {
  return {
    Cookie: COOKIE,
    'Content-Type': 'application/json',
    'Agw-Js-Conv': 'str',
    'x-creative-source': 'cue',
    'X-csrftoken': cookieVal('csrftoken'),
    'x-creative-csrf-token': cookieVal('x-creative-csrf-token'),
    Origin: 'https://ads.tiktok.com',
    Referer: 'https://ads.tiktok.com/creative/creativestudio/create',
    'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
  };
}
async function bff(path, { method = 'GET', body } = {}) {
  const res = await fetch(`${BFF}${path}${path.includes('?') ? '&' : '?'}${QS}`, {
    method, headers: bffHeaders(), body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = {}; try { json = JSON.parse(text); } catch (e) {}
  if (!res.ok || (json.code !== undefined && json.code !== 0)) {
    // Diagnostic line: status, Symphony code/message and the log id. Never the cookie.
    console.error(new Date().toISOString(), 'upstream', method, path, 'HTTP', res.status, 'code', json.code, 'msg', JSON.stringify(json.message || json.msg || text.slice(0, 160)), 'logid', res.headers.get('x-tt-logid') || '');
  }
  if (res.status === 401 || res.status === 403 || json.code === 40100 || /login/i.test(json.message || '')) {
    throw Object.assign(new Error('Symphony session expired. Refresh SYMPHONY_COOKIE.'), { status: 401 });
  }
  if (!res.ok || (json.code !== undefined && json.code !== 0)) {
    throw Object.assign(new Error(`${path}: ${json.message || res.status}`), { status: res.status === 200 ? 502 : res.status, code: json.code });
  }
  return json.data;
}

// ---- pure helpers (also used by tests) -----------------------------------
function dataUrlToBuffer(dataUrl) {
  const m = /^data:(image\/(?:png|jpeg|webp));base64,(.+)$/.exec(dataUrl || '');
  if (!m) throw Object.assign(new Error('images must be PNG/JPEG/WebP data URLs'), { status: 400 });
  return Buffer.from(m[2], 'base64');
}
function buildGenRequest({ urls, prompt, model = DEFAULT_MODEL }) {
  return { images: urls, prompt, model, settings: JSON.stringify({ images: urls, aiModel: model, prompt }) };
}
function taskState(d) {
  const url = d.previewLink || d.coverImage || '';
  // draftTaskStatus 2 is "generating" (seen live on a draft that later succeeded), so only the status text decides failure.
  if (/fail|error|reject/i.test(d.status || '')) return { status: 'failed', url: '', reason: d.status };
  if (url) return { status: 'done', url };
  return { status: 'running', url: '' };
}

// ---- routes --------------------------------------------------------------
async function handle(req, res, url) {
  if (url.pathname === '/health') return send(res, 200, { ok: !!COOKIE, model: DEFAULT_MODEL, account: COOKIE ? 'session set' : 'SYMPHONY_COOKIE missing' });
  if (!COOKIE) return send(res, 503, { error: 'SYMPHONY_COOKIE is not set' });

  if (req.method === 'POST' && url.pathname === '/api/edit') {
    const body = JSON.parse(await readBody(req) || '{}');
    if (!body.prompt || !Array.isArray(body.images) || !body.images.length) return send(res, 400, { error: 'need prompt and at least one image' });
    if (body.images.length > 4) return send(res, 400, { error: 'at most 4 images' });
    const creds = await bff('/upload/token', { method: 'POST', body: {} });
    const urls = [];
    for (const img of body.images) urls.push((await uploadImage(dataUrlToBuffer(img), creds)).url);
    const data = await bff('/i2v/gen_i2i_image', { method: 'POST', body: buildGenRequest({ urls, prompt: body.prompt, model: body.model }) });
    const draft = (data.draft_infos || [])[0] || {};
    return send(res, 200, { taskId: data.task_id, draftId: draft.id, inputs: urls });
  }
  if (req.method === 'GET' && url.pathname === '/api/task') {
    const id = url.searchParams.get('draftId');
    if (!id) return send(res, 400, { error: 'draftId required' });
    const d = await bff(`/history/task/detail?draftId=${encodeURIComponent(id)}`);
    return send(res, 200, Object.assign({ draftId: id }, taskState(d)));
  }
  if (req.method === 'GET' && url.pathname === '/api/fetch') {
    const target = new URL(url.searchParams.get('url') || '');
    if (!CDN_HOSTS.test(target.hostname)) return send(res, 400, { error: 'host not allowed' });
    const up = await fetch(target);
    res.writeHead(up.status, { 'Content-Type': up.headers.get('content-type') || 'image/jpeg', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' });
    return res.end(Buffer.from(await up.arrayBuffer()));
  }
  send(res, 404, { error: 'not found' });
}
function readBody(req) { return new Promise((ok, no) => { let s = ''; req.on('data', c => { s += c; if (s.length > 40e6) no(new Error('too large')); }); req.on('end', () => ok(s)); req.on('error', no); }); }
function send(res, status, obj) { res.writeHead(status, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); }

const server = http.createServer((req, res) => {
  if (req.method === 'OPTIONS') { res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Allow-Methods': 'GET,POST' }); return res.end(); }
  const url = new URL(req.url, `http://localhost:${PORT}`);
  handle(req, res, url).catch(e => { console.error(new Date().toISOString(), req.method, url.pathname, '->', e.message); send(res, e.status || 500, { error: e.message }); });
});
// Ask for the cookie on the terminal when it was not given through the environment. Typing is hidden.
function askCookie() {
  return new Promise(resolve => {
    if (!process.stdin.isTTY) return resolve('');
    const readline = require('readline');
    const muted = new (require('stream').Writable)({ write(c, e, cb) { cb(); } });
    const rl = readline.createInterface({ input: process.stdin, output: muted, terminal: true });
    process.stdout.write('Paste the Studio Cookie header value (hidden), then press Enter: ');
    rl.question('', ans => { rl.close(); process.stdout.write('\n'); resolve(ans.trim()); });
  });
}
function start() {
  server.listen(PORT, '127.0.0.1', () => console.log(`Remi Symphony proxy on http://localhost:${PORT} (model ${DEFAULT_MODEL}, session ${COOKIE ? 'set' : 'MISSING'})`));
}
if (require.main === module) {
  if (COOKIE || !process.stdin.isTTY) start();
  else askCookie().then(c => {
    const cookie = c.replace(/^cookie:\s*/i, '').replace(/^['"]|['"]$/g, '');
    if (!/sessionid/.test(cookie)) console.error('Warning: that does not look like a Studio cookie (no sessionid). Starting anyway.');
    // Run the real server as a child with --watch, so edits to proxy/*.js restart it without asking for the cookie again.
    const { spawn } = require('child_process');
    const child = spawn(process.execPath, ['--watch', '--watch-preserve-output', __filename], { env: Object.assign({}, process.env, { SYMPHONY_COOKIE: cookie }), stdio: 'inherit' });
    child.on('exit', code => process.exit(code || 0));
  });
}
module.exports = { buildGenRequest, taskState, dataUrlToBuffer };
