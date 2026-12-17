# Sähkö now: Finnish electricity price + dishwasher planner

A home-screen web app that shows:

- the current Finnish spot price (15-min slots, incl. VAT 25.5 % + your margin, default 0.60 c/kWh)
- the best **4 h Eco** slot that starts at 22:00 or later and finishes by 07:00 (option 2: the cheapest 4 h starting at 20:00 or later), with the delay-timer setting, plus the cheapest 4 h at any time if that is cheaper
- the three cheapest non-overlapping **90 min** quick-run slots, any time of day
- a price chart for today and tomorrow, and periods at or below a "cheap" limit (default 3 c)

A GitHub Action (`.github/workflows/update.yml`) runs every hour. It fetches prices from
spot-hinta.fi (porssisahko.net as a backup), saves them to `data.json`, publishes the page with GitHub Pages,
and — once a night's prices are all known (usually ~14:00) — sends two ntfy notifications:
a plan for tonight right away, and **"Start the dishwasher now"** scheduled for the best start time.

## Files

| File | What it does |
|---|---|
| `index.html` | the page |
| `logic.js` | window calculations, shared by the page and the Action |
| `update.mjs` | the Action script: fetch prices, schedule notifications |
| `data.json`, `state.json` | written by the Action |

## Setup

1. Settings → Pages → Source: **GitHub Actions**.
2. Install the **ntfy** app (Play Store / F-Droid), add a subscription to a long random topic name.
3. Settings → Secrets and variables → Actions → New repository secret: `NTFY_TOPIC` = that topic name.
4. Actions → Update prices → Run workflow.
5. Open `https://<user>.github.io/<repo>/` in Chrome on the phone → ⋮ → **Add to Home screen**.

Change the margin for notifications in the workflow (`MARGIN`); the page has its own settings.

Run locally: `node update.mjs` (without `NTFY_TOPIC` it only prints the notifications), then serve the folder
with any static server, e.g. `python3 -m http.server`.
