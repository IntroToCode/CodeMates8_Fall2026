// Structural and data tests for index.html. No browser needed: we read the file,
// check the pieces every screen depends on, and evaluate the page's data block.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const script = html.match(/<script>([\s\S]*)<\/script>/)[1];

// Pull the data constants out of the script without running the DOM code.
function dataBlock() {
  const start = script.indexOf('const TPL=');
  const end = script.indexOf('/* ============ HELPERS ============ */');
  const src = script.slice(start, end);
  // eslint-disable-next-line no-new-func
  return new Function(`${src}; return {TPL, POSTS, DRAFTS, DEFAULT_PLAN, MOMENTS, CAL_START};`)();
}

test('every screen the nav links to exists', () => {
  for (const id of ['v-home', 'v-sync', 'v-today', 'v-calendar', 'v-trends', 'v-studio', 'v-review']) {
    assert.ok(html.includes(`id="${id}"`), `missing section ${id}`);
  }
  for (const href of ['#today', '#calendar', '#trends', '#studio', '#review']) {
    assert.ok(html.includes(`href="${href}"`), `nav missing ${href}`);
  }
});

test('sync offers exactly TikTok, Instagram and YouTube Shorts', () => {
  const plats = [...html.matchAll(/class="plat" data-p="([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(plats, ['TikTok', 'Instagram', 'YouTube Shorts']);
});

test('every format has a video, a poster, and beats that sum to one', () => {
  const { TPL } = dataBlock();
  assert.ok(TPL.length >= 10);
  for (const t of TPL) {
    assert.ok(fs.existsSync(path.join(ROOT, 'media', `${t.id}.mp4`)), `${t.id}.mp4 missing`);
    assert.ok(fs.existsSync(path.join(ROOT, 'media', `${t.id}.jpg`)), `${t.id}.jpg missing`);
    const sum = t.beats.reduce((a, b) => a + b.f, 0);
    assert.ok(Math.abs(sum - 1) < 0.02, `${t.id} beats sum to ${sum}`);
    assert.ok(t.beats.length >= 4 && t.beats.length <= 6, `${t.id} has ${t.beats.length} beats`);
    for (const k of ['hook', 'why', 'keep', 'change', 'need', 'tip', 'bench', 'benchN', 'easy', 'heat']) {
      assert.ok(t[k] !== undefined && t[k] !== '', `${t.id} missing ${k}`);
    }
  }
});

test('posts, drafts and the default plan only reference formats that exist', () => {
  const { TPL, POSTS, DRAFTS, DEFAULT_PLAN } = dataBlock();
  const ids = new Set(TPL.map(t => t.id));
  for (const p of POSTS) assert.ok(ids.has(p.tpl), `post ${p.n} -> ${p.tpl}`);
  for (const d of DRAFTS) assert.ok(ids.has(d.tpl), `draft ${d.id} -> ${d.tpl}`);
  const draftIds = new Set(DRAFTS.map(d => d.id));
  for (const [day, evs] of Object.entries(DEFAULT_PLAN)) {
    for (const e of evs) {
      assert.ok(ids.has(e.tpl), `${day} -> ${e.tpl}`);
      if (e.draft) assert.ok(draftIds.has(e.draft), `${day} -> draft ${e.draft}`);
    }
  }
});

test('each post has a 13-point retention curve that starts at 100 and never rises', () => {
  const { POSTS } = dataBlock();
  for (const p of POSTS) {
    assert.equal(p.curve.length, 13, `post ${p.n}`);
    assert.equal(p.curve[0], 100);
    for (let i = 1; i < p.curve.length; i++) assert.ok(p.curve[i] <= p.curve[i - 1], `post ${p.n} rises at ${i}`);
    assert.equal(p.curve[3], p.kept, `post ${p.n}: kept-at-3s should match curve[3]`);
  }
});

test('the default plan never schedules a post on a finals day', () => {
  const { DEFAULT_PLAN, MOMENTS } = dataBlock();
  for (const day of Object.keys(DEFAULT_PLAN)) {
    const m = MOMENTS[day];
    assert.ok(!(m && /Finals/.test(m.t)), `${day} is a finals day`);
  }
});

test('the page never ships a key, token or password', () => {
  assert.doesNotMatch(html, /(api[_-]?key|secret|bearer|password)\s*[:=]\s*["'][^"']{8,}/i);
});
