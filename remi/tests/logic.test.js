// Behaviour tests: load index.html in jsdom and exercise the pure parts of the
// page logic (time formatting, routing, calendar scheduling, the agent's
// timeline commands). Video playback is stubbed; jsdom has no media engine.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const script = html.match(/<script>([\s\S]*)<\/script>/)[1];
const markup = html.replace(/<script>[\s\S]*<\/script>/, '');

function load() {
  const dom = new JSDOM(`<!doctype html><html><head></head><body>${markup}</body></html>`, {
    pretendToBeVisual: true,
    url: 'http://localhost/',
    runScripts: 'dangerously',
  });
  const w = dom.window;
  w.HTMLMediaElement.prototype.play = function () { return Promise.resolve(); };
  w.HTMLMediaElement.prototype.pause = function () {};
  w.HTMLMediaElement.prototype.load = function () {};
  const ctx = { fillRect() {}, drawImage() {}, clearRect() {}, beginPath() {}, ellipse() {}, stroke() {}, fill() {}, save() {}, restore() {}, setLineDash() {}, fillText() {}, clip() {} };
  w.HTMLCanvasElement.prototype.getContext = () => ctx;
  w.HTMLCanvasElement.prototype.toDataURL = () => '';
  w.requestAnimationFrame = cb => setTimeout(() => cb(Date.now()), 0);
  w.cancelAnimationFrame = id => clearTimeout(id);
  w.matchMedia = () => ({ matches: false, addListener() {}, removeListener() {} });
  w.scrollTo = () => {};
  w.Element.prototype.scrollIntoView = () => {};
  w.Element.prototype.setPointerCapture = () => {};
  // Run the page script as a real <script> so its top-level const/let land in the global lexical scope.
  const el = w.document.createElement('script'); el.textContent = script; w.document.body.appendChild(el);
  // const/let at the top level of an eval'd script do not become window properties; read them through eval.
  w.g = name => w.eval(name);
  open.push(w);
  return w;
}
const open = [];
// The page keeps timers running (typewriter, carousel). Close every window so the runner can exit.
test.afterEach(() => { while (open.length) open.pop().close(); });

function withReference(w, id, duration) {
  w.loadProject(id);
  const r = w.g('REF')[id];
  Object.defineProperty(r.v, 'duration', { value: duration, configurable: true });
  r.v.dispatchEvent(new w.Event('loadedmetadata'));
  return w;
}

test('tc() formats seconds as mm:ss.d', () => {
  const w = load();
  assert.equal(w.g('tc')(0), '00:00.0');
  assert.equal(w.g('tc')(9.96), '00:10.0');
  assert.equal(w.g('tc')(75.25), '01:15.3');
});

test('a fresh visitor is routed to sync before anything else', () => {
  const w = load();
  w.location.hash = '#today';
  w.route();
  assert.ok(w.document.getElementById('v-sync').classList.contains('on'));
});

test('addToNextFreeDay skips finals and days that already have a post', () => {
  const w = load();
  const planned = Object.keys(w.g('plan'));
  const day = w.addToNextFreeDay('grwm-loading-bar');
  assert.ok(day, 'should find a day');
  assert.ok(!planned.includes(day), 'should not double-book');
  const m = w.g('MOMENTS')[day];
  assert.ok(!(m && /Finals/.test(m.t)), 'should not land on finals');
});

test('loading a project builds clips from the reference beats once the video duration is known', () => {
  const w = withReference(load(), 'grwm-loading-bar', 20);
  assert.equal(w.g('P').clips.length, 5);
  assert.ok(Math.abs(w.g('total')() - 20) < 0.05, `total ${w.g('total')()}`);
  assert.equal(w.g('P').clips[0].label, '0%');
});

test('the agent tightens the hook and keeps the rest', () => {
  const w = withReference(load(), 'grwm-loading-bar', 20);
  const before = w.g('P').clips.length;
  w.agDo('Tighten the hook to 1.5s');
  assert.equal(w.g('P').clips.length, before);
  assert.ok(Math.abs((w.g('P').clips[0].out - w.g('P').clips[0].in) - 1.5) < 0.01);
});

test('the agent gets a long cut under 15 seconds without touching the hook or the last beat', () => {
  const w = withReference(load(), 'grwm-loading-bar', 20);
  const first = w.g('P').clips[0].out - w.g('P').clips[0].in;
  const last = w.g('P').clips.at(-1).out - w.g('P').clips.at(-1).in;
  w.agDo('Get it under 15s');
  assert.ok(w.g('total')() <= 15.01, `total ${w.g('total')()}`);
  assert.ok(Math.abs((w.g('P').clips[0].out - w.g('P').clips[0].in) - first) < 0.01);
  assert.ok(Math.abs((w.g('P').clips.at(-1).out - w.g('P').clips.at(-1).in) - last) < 0.01);
});

// ---- AI editor: request builder and backend detection ----
test('the AI editor maps the model label to a Symphony image model id', () => {
  const w = load();
  assert.equal(w.aiModelId('Nano Banana'), 'gemini');
  assert.equal(w.aiModelId('Seedream 4.5'), 'genai_seedream4.5');
  assert.equal(w.aiModelId(undefined), 'gemini');
});

test('the AI editor builds a two-image request whose prompt carries the note and protects the rest of the frame', () => {
  const w = load();
  const base = w.document.createElement('canvas'), draw = w.document.createElement('canvas');
  base.width = draw.width = 540; base.height = draw.height = 960;
  const r = w.aiBuildRequest({ base, draw, note: 'the mug is bright red.', model: 'Nano Banana' });
  assert.equal(r.images.length, 2);
  assert.equal(r.model, 'gemini');
  assert.match(r.prompt, /inside the marked area, the mug is bright red\./);
  assert.match(r.prompt, /Do not draw the ellipse/);
  assert.match(r.prompt, /Keep everything outside the marked area identical/);
});

test('the AI editor falls back to the preview when the local proxy is unreachable', async () => {
  const w = load();
  w.fetch = () => Promise.reject(new Error('ECONNREFUSED'));
  assert.equal(await w.aiDetect(), 'stub');
});

test('the AI editor uses Symphony when the local proxy answers healthy', async () => {
  const w = load();
  w.fetch = () => Promise.resolve({ json: async () => ({ ok: true }) });
  assert.equal(await w.aiDetect(), 'symphony');
});
