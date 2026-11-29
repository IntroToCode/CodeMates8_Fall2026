# Remi

A creator coach for people who post short-form video on the side. One static page, no build step.

Flow: Home → Sync an account → Who do you watch → Today → Calendar → Trends → Studio (timeline editor + AI editor) → Hit vs Flop.

## Run it

```bash
cd remi
python3 -m http.server 8765
# open http://localhost:8765/index.html
```

Any static server works. There is no backend; state lives in the browser's localStorage.

## Test it

```bash
cd remi
npm ci
npm test
```

Tests use Node's built-in runner plus jsdom. `tests/page.test.js` checks the page structure and the data block (formats, posts, plan). `tests/logic.test.js` loads the page in jsdom and exercises routing, calendar scheduling and the Studio agent's timeline commands.

## Where things are

| Part | Where in `index.html` |
|---|---|
| Data (formats, posts, drafts, plan) | `/* ============ DATA ============ */` |
| Router and screens | `/* ============ ROUTER ============ */` |
| Sync + follow circle | `/* ============ SYNC ============ */`, `FOLLOW CIRCLE` |
| Today feed and panels | `/* ============ TODAY ============ */`, `TODAY panels` |
| Trends and dissect | `/* ============ TRENDS ============ */` |
| Studio: data model, timeline, playback, agent | `/* ============ STUDIO ... */` |
| AI editor | `/* ============ AI editor ============ */` |
| Calendar | `/* ============ CALENDAR ============ */` |
| Hit vs Flop | `/* ============ REVIEW ============ */` |

`media/` holds the 16 reference videos (public TikToks and Reels, compressed to 540p) and their posters.

## What is real and what is faked

Real: the reference videos and their beat dissects; the timeline editor really cuts and plays them and your uploads. Faked: the account sync, the 9 past posts and all metrics, Remi's chat replies, the Seedance call in the AI editor (the request is built, the call is stubbed).

## Refresh trend numbers

The formats in Trends and Studio (`const TPL` in `index.html`) carry a heat score and a trending flag that are a snapshot of Hayley's viral radar Base (it runs daily). To refresh them:

```bash
cd remi
python3 scripts/sync_radar.py
```

The script reads the radar's "Viral Formats" table through `lark-cli` (log in once with `lark-cli auth login`; no token lives in the repo), matches each format by name, and rewrites only `heat` and `trending` in place. The benchmark views (`bench` / `benchN`) are the small-account benchmark Remi shows a side-poster and are left alone; the radar's "Top Views" is the biggest source video, a different number. It prints an old → new table and exits non-zero without writing if any format cannot be matched. `--dry-run` shows the table without touching the file; `--from export.ndjson` uses a saved export instead of the network. Run `npm test` afterwards.

## Working in this repo

- Never push to `main`. Branch from `main`, open a pull request, get one teammate approval and a green `test` check, then merge.
- One issue per feature. Name the branch after the issue (`12-calendar-week-view`).
- Add or update a test with every change to `index.html`. CI runs `npm test` on every pull request.
- No keys, tokens or passwords in the repo, ever. If a feature needs a key, read it from an environment variable in a local proxy and document the variable name.
