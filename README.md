# Condition Log

A single-page web app for tracking body-composition photos and weight under
**locked conditions**. The same body can read as 13% or 17% bodyfat depending on
the day — fasted vs fed, morning vs evening, flexed vs relaxed, different light.
This app's only job is to keep those conditions consistent and to flag it loudly
when they aren't.

It is not a fitness tracker. Every feature exists to make photos more comparable
to each other. If a feature doesn't do that, it isn't here.

## How it works

1. **Define your protocol once** — day of week, time window, fed state, pose, and
   a free-text location note (e.g. *"hallway bathroom, overhead light on, door
   closed"*). It stays pinned to the top of the app.
2. **Log an entry** — date, time, weight (required), fed state, pose, up to four
   photos (front/side/back/extra), an optional manual bodyfat %, and a note.
   On save it's compared against the protocol; anything that deviates is saved
   but marked **off-protocol**, with the deviating fields named (`fed, +2 days`).
3. **Compare** two entries side by side with conditions labelled. If the
   conditions differ, a banner warns that the difference you're seeing may not be
   real. This is the point of the whole app.
4. **Trend** shows weight over time — solid points on-protocol, hollow
   off-protocol — with a 7-entry moving average, since raw weight is noisy.

### FFMI

If you enter your height (once, in Settings) and a bodyfat estimate on an entry,
FFMI is shown as `lean_kg / height_m²`, with the reference line: *18–19
untrained, 22–24 trained natural, 25 practical ceiling.* Bodyfat is **never**
estimated from photos or weight — you enter it or it stays blank.

## Data

- Everything is stored locally in **IndexedDB** (photos as blobs). Nothing leaves
  the device. No accounts, no sync, no analytics.
- **Export** all entries to one JSON file (photos included as base64) and
  **import** it back. Delete individual entries with confirmation.

## Running it

It's a static site — no build step, no dependencies. Open `index.html` directly,
or serve the folder:

```
python3 -m http.server 8000
```

### Deploy to GitHub Pages

Push this directory to a repository and enable Pages (Settings → Pages → deploy
from branch). No configuration needed; a `.nojekyll` file is included so the
assets are served as-is. Works offline and on mobile Safari.

## Files

- `index.html` — markup for all views
- `styles.css` — dark, high-contrast, mobile-first
- `app.js` — IndexedDB, protocol comparison, all views
