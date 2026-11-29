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

Real: the reference videos and their beat dissects; the timeline editor really cuts and plays them and your uploads; the AI editor when the local proxy is running (below). Faked: the account sync, the 9 past posts and all metrics, Remi's chat replies, and the AI editor on the hosted demo (it shows a preview).

## AI editor on Symphony (local only)

The AI editor sends the circled frame to Symphony Creative Studio (TikTok's internal creative tool) and swaps the clip for the result. It goes through a small local proxy so the page never holds a session and nothing secret is in the repo.

```bash
cd remi
node proxy/server.js          # asks you to paste the Studio cookie (hidden), then listens on http://localhost:8787
python3 -m http.server 8765   # in another terminal, then open http://localhost:8765/index.html
```

You can also set `SYMPHONY_COOKIE` in the environment instead of pasting.

How to get the cookie (test account only, never a client account): open Creative Studio in Chrome, DevTools → Network → click any `creative_bff_i18n` request → Request Headers → copy the whole `Cookie` value. It expires after a while; refresh it the same way. The proxy only talks to `ads.tiktok.com` and its image store.

What happens on **Fix it**: the page uploads two JPEGs (the frame and the frame with your circle), the proxy uploads them to Symphony's image store (signed upload, same as the web app), calls image generation (`gemini` = Nano Banana, or Seedream 4.5), polls until the draft has a preview, then the page shows Before/After. **Apply to clip** replaces the clip with the result image for the clip's duration.

Environment variables: `SYMPHONY_COOKIE` (required), `SYMPHONY_PROXY_PORT` (8787), `SYMPHONY_IMAGE_MODEL` (`gemini` or `genai_seedream4.5`), `SYMPHONY_IMAGEX_REGION` (only if signing fails).

Without the proxy, or when the page is not served from localhost, the AI editor shows a preview and says so.

## Working in this repo

- Never push to `main`. Branch from `main`, open a pull request, get one teammate approval and a green `test` check, then merge.
- One issue per feature. Name the branch after the issue (`12-calendar-week-view`).
- Add or update a test with every change to `index.html`. CI runs `npm test` on every pull request.
- No keys, tokens or passwords in the repo, ever. If a feature needs a key, read it from an environment variable in a local proxy and document the variable name.
