// Tests for scripts/sync_radar.py: after a sync the DATA block must still parse,
// every TPL entry must keep an integer heat and a boolean trending flag, and
// nothing outside those two fields may change (bench/benchN are the small-account
// benchmark and are left alone on purpose). Runs the real script against a
// temp copy of index.html with a fixture export (no network, no lark-cli).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const SCRIPT = path.join(ROOT, 'scripts', 'sync_radar.py');
const original = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

function dataBlock(html) {
  const script = html.match(/<script>([\s\S]*)<\/script>/)[1];
  const src = script.slice(script.indexOf('const TPL='), script.indexOf('/* ============ HELPERS ============ */'));
  // eslint-disable-next-line no-new-func
  return new Function(`${src}; return {TPL, POSTS, DRAFTS, DEFAULT_PLAN, MOMENTS, CAL_START};`)();
}

function slug(name) { return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''); }

// Build a fixture export from the current TPL names so the test never depends on live data.
function fixture(overrides = {}) {
  const { TPL } = dataBlock(original);
  return TPL.map((t, i) => Object.assign({
    Format: t.name === 'GRWM loading bar' ? 'GRWM Loading Bar' : t.id.replace(/-/g, ' '),
    Heat: 50 + i + 0.4,
    'New in 7 Days': i % 2,
  }, overrides[t.id] || {})).map(r => JSON.stringify(r)).join('\n') + '\n';
}

function runSync(ndjson, extra = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'remi-sync-'));
  const html = path.join(dir, 'index.html');
  const fx = path.join(dir, 'formats.ndjson');
  fs.writeFileSync(html, original);
  fs.writeFileSync(fx, ndjson);
  const res = spawnSync('python3', [SCRIPT, '--html', html, '--from', fx, ...extra], { encoding: 'utf8' });
  return { res, html: fs.readFileSync(html, 'utf8') };
}

test('fixture slugs line up with every TPL id (the matching rule the script uses)', () => {
  const { TPL } = dataBlock(original);
  const rows = fixture().trim().split('\n').map(JSON.parse);
  assert.deepEqual(rows.map(r => slug(r.Format)), TPL.map(t => t.id));
});

test('after a sync the DATA block parses and every entry has an integer heat and a true-or-absent trending flag', () => {
  const { res, html } = runSync(fixture());
  assert.equal(res.status, 0, res.stderr);
  const { TPL } = dataBlock(html);
  const before = dataBlock(original).TPL;
  assert.equal(TPL.length, before.length);
  TPL.forEach((t, i) => {
    assert.equal(typeof t.heat, 'number', `${t.id} heat`);
    assert.ok(Number.isInteger(t.heat) && t.heat >= 0 && t.heat <= 100, `${t.id} heat ${t.heat}`);
    // the flag is only written when true, so absent means false
    assert.ok(t.trending === true || t.trending === undefined, `${t.id} trending ${t.trending}`);
    // values came from the fixture, not from the old snapshot
    assert.equal(t.heat, 50 + i);
    // the benchmark is not touched by the sync
    assert.equal(t.bench, before[i].bench);
    assert.equal(t.benchN, before[i].benchN);
    assert.equal(!!t.trending, i % 2 === 1);
    // everything else is untouched
    const strip = o => { const c = { ...o }; delete c.heat; delete c.trending; return c; };
    assert.deepEqual(strip(t), strip(before[i]), `${t.id} changed a field other than heat/trending`);
  });
});

test('only the TPL lines change; the rest of index.html is byte-identical', () => {
  const { html } = runSync(fixture());
  const a = original.split('\n'), b = html.split('\n');
  assert.equal(a.length, b.length);
  const changed = a.map((l, i) => (l === b[i] ? null : l)).filter(Boolean);
  assert.ok(changed.length > 0);
  for (const l of changed) assert.match(l, /^\s*\{id:'/, `unexpected change on line: ${l.slice(0, 60)}`);
  assert.ok(html.includes("DRAFTS=[") && html.includes('/* ============ HELPERS ============ */'));
});

test('an id with no Base row fails the sync and writes nothing', () => {
  const rows = fixture().trim().split('\n').map(JSON.parse);
  rows[3].Format = 'Something Else Entirely';
  const { res, html } = runSync(rows.map(r => JSON.stringify(r)).join('\n') + '\n');
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /no match in Base/);
  assert.equal(html, original);
});

test('a row without Heat is reported instead of guessed', () => {
  const { TPL } = dataBlock(original);
  const { res, html } = runSync(fixture({ [TPL[0].id]: { Heat: null } }));
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /no Heat/);
  assert.equal(html, original);
});

test('--dry-run prints the table and leaves the file alone', () => {
  const { res, html } = runSync(fixture(), ['--dry-run']);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /grwm-loading-bar/);
  assert.match(res.stdout, /dry run/);
  assert.equal(html, original);
});
