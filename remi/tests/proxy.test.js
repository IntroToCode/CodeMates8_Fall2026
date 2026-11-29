// Unit tests for the Symphony proxy's pure parts. No network: the upload signer and
// the request/status mappers are exercised with fixed inputs.
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildGenRequest, taskState, dataUrlToBuffer } = require('../proxy/server');
const { crc32, sign, canonicalQuery } = require('../proxy/imagex');

test('buildGenRequest sends the same urls/model/prompt in the body and in the settings string', () => {
  const r = buildGenRequest({ urls: ['https://p19-creative-tool-sg.tiktokcdn.com/a~tplv-x.image'], prompt: 'make it red', model: 'gemini' });
  assert.deepEqual(Object.keys(r).sort(), ['images', 'model', 'prompt', 'settings']);
  assert.deepEqual(JSON.parse(r.settings), { images: r.images, aiModel: 'gemini', prompt: 'make it red' });
});

test('taskState maps the Studio draft detail to running / done / failed', () => {
  assert.equal(taskState({ status: 'created', previewLink: '' }).status, 'running');
  assert.deepEqual(taskState({ status: 'created', previewLink: 'https://cdn/x.image' }), { status: 'done', url: 'https://cdn/x.image' });
  assert.equal(taskState({ status: 'failed', previewLink: '' }).status, 'failed');
  assert.equal(taskState({ status: 'created', previewLink: '', draftTaskStatus: 2 }).status, 'running');
});

test('dataUrlToBuffer accepts image data urls only', () => {
  assert.equal(dataUrlToBuffer('data:image/png;base64,aGk=').toString(), 'hi');
  assert.throws(() => dataUrlToBuffer('data:text/plain;base64,aGk='), /PNG\/JPEG\/WebP/);
  assert.throws(() => dataUrlToBuffer('https://example.com/a.png'));
});

test('crc32 matches the reference value the upload host checks', () => {
  assert.equal(crc32(Buffer.from('hello')), '3610a686');
  assert.equal(crc32(Buffer.alloc(0)), '00000000');
});

test('canonicalQuery sorts keys and encodes values', () => {
  assert.equal(canonicalQuery({ Version: '2018-08-01', Action: 'ApplyImageUpload', FileSize: 12 }), 'Action=ApplyImageUpload&FileSize=12&Version=2018-08-01');
});

test('sign produces a SigV4 header over host, date, token and payload hash', () => {
  const creds = { AccessKeyId: 'AKIDTEST', SecretAccessKey: 'secret', SessionToken: 'tok' };
  const h = sign({ method: 'GET', query: { Action: 'ApplyImageUpload', Version: '2018-08-01' }, body: '', creds });
  assert.match(h.Authorization, /^AWS4-HMAC-SHA256 Credential=AKIDTEST\/\d{8}\/[\w-]+\/imagex\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date;x-amz-security-token, Signature=[0-9a-f]{64}$/);
  assert.equal(h['x-amz-security-token'], 'tok');
  assert.equal(h['x-amz-content-sha256'], 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.equal(h.host, undefined, 'host is set by fetch, not by us');
});
