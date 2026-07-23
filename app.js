/* Condition Log — vanilla JS, IndexedDB. No backend, no framework.
 * Every feature serves one goal: keeping conditions comparable. */

'use strict';

/* ============================================================
 * IndexedDB
 * ==========================================================*/
const DB_NAME = 'conditionLog';
const DB_VERSION = 1;
let _db = null;

function openDB() {
  return new Promise((resolve, reject) => {
    if (_db) return resolve(_db);
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains('entries')) {
        db.createObjectStore('entries', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('meta')) {
        db.createObjectStore('meta', { keyPath: 'key' });
      }
    };
    req.onsuccess = () => { _db = req.result; resolve(_db); };
    req.onerror = () => reject(req.error);
  });
}

function tx(store, mode) {
  return openDB().then((db) => db.transaction(store, mode).objectStore(store));
}

function reqToPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function metaGet(key) {
  const store = await tx('meta', 'readonly');
  const row = await reqToPromise(store.get(key));
  return row ? row.value : null;
}
async function metaSet(key, value) {
  const store = await tx('meta', 'readwrite');
  return reqToPromise(store.put({ key, value }));
}
async function entriesAll() {
  const store = await tx('entries', 'readonly');
  const all = await reqToPromise(store.getAll());
  // newest first
  return all.sort((a, b) => (b.datetime || '').localeCompare(a.datetime || ''));
}
async function entryPut(entry) {
  const store = await tx('entries', 'readwrite');
  return reqToPromise(store.put(entry));
}
async function entryDelete(id) {
  const store = await tx('entries', 'readwrite');
  return reqToPromise(store.delete(id));
}
async function entriesClear() {
  const store = await tx('entries', 'readwrite');
  return reqToPromise(store.clear());
}

/* ============================================================
 * Small utilities
 * ==========================================================*/
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const PHOTO_SLOTS = ['front', 'side', 'back', 'extra'];

function pad(n) { return String(n).padStart(2, '0'); }
function todayISO() {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function nowTime() {
  const d = new Date();
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
/* Parse an ISO date (YYYY-MM-DD) as a local date, avoiding UTC shift. */
function parseLocalDate(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d);
}
function timeToMinutes(t) {
  if (!t) return null;
  const [h, m] = t.split(':').map(Number);
  return h * 60 + m;
}
function fmtDate(iso) {
  const d = parseLocalDate(iso);
  return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
}
function fmtDateShort(iso) {
  const d = parseLocalDate(iso);
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
function to12h(t) {
  if (!t) return '';
  let [h, m] = t.split(':').map(Number);
  const ap = h >= 12 ? 'pm' : 'am';
  h = h % 12; if (h === 0) h = 12;
  return `${h}:${pad(m)}${ap}`;
}

/* ============================================================
 * Image handling — downscale before storing to keep IndexedDB
 * (and JSON exports) from ballooning.
 * ==========================================================*/
const MAX_DIM = 1280;
function processImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      let { width, height } = img;
      const scale = Math.min(1, MAX_DIM / Math.max(width, height));
      width = Math.round(width * scale);
      height = Math.round(height * scale);
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      canvas.getContext('2d').drawImage(img, 0, 0, width, height);
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error('Image processing failed'));
      }, 'image/jpeg', 0.82);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Could not read image')); };
    img.src = url;
  });
}
function blobToDataURL(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}
async function dataURLToBlob(dataURL) {
  const res = await fetch(dataURL);
  return res.blob();
}

/* Track object URLs per render pass so we can revoke and avoid leaks. */
let _liveURLs = [];
function objURL(blob) {
  const u = URL.createObjectURL(blob);
  _liveURLs.push(u);
  return u;
}
function revokeURLs() {
  _liveURLs.forEach((u) => URL.revokeObjectURL(u));
  _liveURLs = [];
}

/* ============================================================
 * Protocol comparison — the heart of the app
 * ==========================================================*/
/* Returns { off: bool, deviations: [str] } comparing an entry to the protocol. */
function evaluateProtocol(entry, protocol) {
  const dev = [];
  if (!protocol) return { off: false, deviations: [] };

  // Day of week: signed distance to nearest protocol day, within a week.
  const entryDow = parseLocalDate(entry.date).getDay();
  let diff = entryDow - protocol.dayOfWeek;      // -6..6
  if (diff > 3) diff -= 7;
  if (diff < -3) diff += 7;
  if (diff !== 0) {
    const n = Math.abs(diff);
    dev.push(`${diff > 0 ? '+' : '−'}${n} day${n === 1 ? '' : 's'}`);
  }

  // Time window
  const t = timeToMinutes(entry.time);
  const start = timeToMinutes(protocol.timeStart);
  const end = timeToMinutes(protocol.timeEnd);
  if (t !== null && start !== null && end !== null) {
    const outside = start <= end ? (t < start || t > end)
                                 : (t < start && t > end); // window wraps midnight
    if (outside) dev.push('time');
  }

  // Fed state
  if (entry.fedState !== protocol.fedState) dev.push(entry.fedState);

  // Pose
  if (entry.pose !== protocol.pose) dev.push(entry.pose);

  return { off: dev.length > 0, deviations: dev };
}

/* ============================================================
 * FFMI
 * ==========================================================*/
function computeFFMI(weightLb, bodyfatPct, heightCm) {
  if (!weightLb || bodyfatPct == null || bodyfatPct === '' || !heightCm) return null;
  const weightKg = Number(weightLb) * 0.45359237;
  const leanKg = weightKg * (1 - Number(bodyfatPct) / 100);
  const hM = Number(heightCm) / 100;
  if (hM <= 0) return null;
  const ffmi = leanKg / (hM * hM);
  return Math.round(ffmi * 10) / 10;
}

/* ============================================================
 * App state + navigation
 * ==========================================================*/
const state = {
  protocol: null,
  heightCm: null,
  pendingPhotos: {},   // slot -> blob (for the log form)
};

const VIEWS = ['setup', 'log', 'timeline', 'compare', 'trend', 'settings'];
function showView(name) {
  revokeURLs();
  VIEWS.forEach((v) => {
    const el = $(`#view-${v}`);
    if (el) el.hidden = (v !== name);
  });
  $$('.tab').forEach((t) => t.classList.toggle('tab--active', t.dataset.view === name));
  if (name === 'timeline') renderTimeline();
  if (name === 'compare') renderCompare();
  if (name === 'trend') renderTrend();
  if (name === 'settings') renderSettings();
}

/* ============================================================
 * Modal helper
 * ==========================================================*/
function modal({ message, actions }) {
  const overlay = $('#modal-overlay');
  $('#modal-message').textContent = message;
  const actionsEl = $('#modal-actions');
  actionsEl.innerHTML = '';
  actions.forEach((a) => {
    const btn = document.createElement('button');
    btn.className = 'btn' + (a.variant ? ` btn--${a.variant}` : '');
    btn.textContent = a.label;
    btn.onclick = () => { overlay.hidden = true; if (a.onClick) a.onClick(); };
    actionsEl.appendChild(btn);
  });
  overlay.hidden = false;
}

/* ============================================================
 * Protocol bar + setup
 * ==========================================================*/
function protocolSummaryHTML(p) {
  if (!p) return '';
  const parts = [
    `<strong>${DAYS[p.dayOfWeek]}</strong>`,
    `<strong>${to12h(p.timeStart)}–${to12h(p.timeEnd)}</strong>`,
    `<strong>${p.fedState}</strong>`,
    `<strong>${p.pose}</strong>`,
  ];
  let html = parts.join(' · ');
  if (p.location) html += `<br>${escapeHTML(p.location)}`;
  return html;
}

function renderProtocolBar() {
  const bar = $('#protocol-bar');
  if (state.protocol) {
    bar.hidden = false;
    $('#protocol-summary').innerHTML = protocolSummaryHTML(state.protocol);
  } else {
    bar.hidden = true;
  }
}

function escapeHTML(s) {
  return String(s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

function heightToCm(value, unit) {
  const v = Number(value);
  if (!v) return null;
  return unit === 'in' ? v * 2.54 : v;
}
function cmToUnit(cm, unit) {
  if (cm == null) return '';
  const v = unit === 'in' ? cm / 2.54 : cm;
  return Math.round(v * 10) / 10;
}

async function loadProtocolIntoForm() {
  const p = state.protocol;
  if (!p) return;
  $('#p-day').value = p.dayOfWeek;
  $('#p-time-start').value = p.timeStart;
  $('#p-time-end').value = p.timeEnd;
  $('#p-fed').value = p.fedState;
  $('#p-pose').value = p.pose;
  $('#p-location').value = p.location || '';
  if (state.heightCm != null) {
    $('#p-height-unit').value = 'cm';
    $('#p-height').value = cmToUnit(state.heightCm, 'cm');
  }
}

function setupSubmit(e) {
  e.preventDefault();
  const newProtocol = {
    dayOfWeek: Number($('#p-day').value),
    timeStart: $('#p-time-start').value,
    timeEnd: $('#p-time-end').value,
    fedState: $('#p-fed').value,
    pose: $('#p-pose').value,
    location: $('#p-location').value.trim(),
  };
  const heightCm = heightToCm($('#p-height').value, $('#p-height-unit').value);

  const wasEditing = !!state.protocol;
  const commit = async () => {
    state.protocol = newProtocol;
    await metaSet('protocol', newProtocol);
    if (heightCm != null) {
      state.heightCm = heightCm;
      await metaSet('heightCm', heightCm);
    }
    renderProtocolBar();
    $('#tabbar').hidden = false;
    setEntryDefaults();
    showView('log');
  };

  if (wasEditing) {
    modal({
      message: 'Changing your protocol means past entries were recorded under different conditions. They stay as-is and keep their original flags. Continue?',
      actions: [
        { label: 'Cancel' },
        { label: 'Change it', variant: 'primary', onClick: commit },
      ],
    });
  } else {
    commit();
  }
}

/* ============================================================
 * Log entry
 * ==========================================================*/
function setEntryDefaults() {
  $('#e-date').value = todayISO();
  $('#e-time').value = nowTime();
  if (state.protocol) {
    $('#e-fed').value = state.protocol.fedState;
    $('#e-pose').value = state.protocol.pose;
  }
  $('#e-weight').value = '';
  $('#e-bf').value = '';
  $('#e-note').value = '';
  state.pendingPhotos = {};
  PHOTO_SLOTS.forEach((slot) => resetPhotoSlot(slot));
  updateEntryPreview();
}

function resetPhotoSlot(slot) {
  const label = $(`.photo-slot[data-slot="${slot}"]`);
  label.classList.remove('photo-slot--filled');
  label.innerHTML = `<input type="file" accept="image/*" data-photo="${slot}" hidden>
    <span class="photo-slot__placeholder">${slot[0].toUpperCase() + slot.slice(1)}</span>`;
  wirePhotoInput(label.querySelector('input'));
}

function wirePhotoInput(input) {
  input.addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const slot = input.dataset.photo;
    try {
      const blob = await processImage(file);
      state.pendingPhotos[slot] = blob;
      const label = $(`.photo-slot[data-slot="${slot}"]`);
      label.classList.add('photo-slot--filled');
      label.innerHTML = '';
      const img = document.createElement('img');
      img.src = objURL(blob);
      label.appendChild(img);
      const clr = document.createElement('button');
      clr.type = 'button';
      clr.className = 'photo-slot__clear';
      clr.textContent = '×';
      clr.onclick = (ev) => { ev.preventDefault(); ev.stopPropagation();
        delete state.pendingPhotos[slot]; resetPhotoSlot(slot); };
      label.appendChild(clr);
    } catch (err) {
      modal({ message: 'That image could not be read. Try another.', actions: [{ label: 'OK' }] });
    }
  });
}

function currentFormEntry() {
  return {
    date: $('#e-date').value,
    time: $('#e-time').value,
    fedState: $('#e-fed').value,
    pose: $('#e-pose').value,
  };
}

function updateEntryPreview() {
  const preview = $('#entry-preview');
  if (!state.protocol || !$('#e-date').value) { preview.hidden = true; return; }
  const { off, deviations } = evaluateProtocol(currentFormEntry(), state.protocol);
  preview.hidden = false;
  if (off) {
    preview.classList.remove('entry-preview--ok');
    preview.textContent = `Off-protocol: ${deviations.join(', ')}. It'll still be saved and flagged.`;
  } else {
    preview.classList.add('entry-preview--ok');
    preview.textContent = 'On-protocol — matches your locked conditions.';
  }
}

async function entrySubmit(e) {
  e.preventDefault();
  const weight = $('#e-weight').value;
  if (!weight) {
    modal({ message: 'Weight is required.', actions: [{ label: 'OK' }] });
    return;
  }
  const date = $('#e-date').value;
  const time = $('#e-time').value;
  const base = {
    date, time,
    fedState: $('#e-fed').value,
    pose: $('#e-pose').value,
  };
  const { off, deviations } = evaluateProtocol(base, state.protocol);

  // Persist photos as blobs.
  const photos = {};
  for (const slot of PHOTO_SLOTS) {
    if (state.pendingPhotos[slot]) photos[slot] = state.pendingPhotos[slot];
  }

  const bf = $('#e-bf').value;
  const entry = {
    id: (crypto.randomUUID ? crypto.randomUUID() : String(Date.now() + Math.random())),
    date,
    time,
    datetime: `${date}T${time || '00:00'}`,
    weightLb: Number(weight),
    fedState: base.fedState,
    pose: base.pose,
    bodyfatPct: bf === '' ? null : Number(bf),
    note: $('#e-note').value.trim(),
    photos,
    offProtocol: off,
    deviations,
    createdAt: new Date().toISOString(),
  };

  await entryPut(entry);
  setEntryDefaults();
  modal({
    message: off
      ? `Saved and flagged off-protocol (${deviations.join(', ')}).`
      : 'Saved. On-protocol.',
    actions: [
      { label: 'View timeline', variant: 'primary', onClick: () => showView('timeline') },
      { label: 'Log another' },
    ],
  });
}

/* ============================================================
 * Timeline
 * ==========================================================*/
function firstPhoto(entry) {
  for (const slot of PHOTO_SLOTS) if (entry.photos && entry.photos[slot]) return entry.photos[slot];
  return null;
}

async function renderTimeline() {
  const list = $('#timeline-list');
  const empty = $('#timeline-empty');
  const entries = await entriesAll();
  list.innerHTML = '';
  if (entries.length === 0) { empty.hidden = false; return; }
  empty.hidden = true;

  entries.forEach((entry) => {
    const card = document.createElement('div');
    card.className = 'entry-card' + (entry.offProtocol ? ' entry-card--off' : '');

    const thumbBlob = firstPhoto(entry);
    if (thumbBlob) {
      const img = document.createElement('img');
      img.className = 'entry-card__thumb';
      img.src = objURL(thumbBlob);
      card.appendChild(img);
    } else {
      const ph = document.createElement('div');
      ph.className = 'entry-card__thumb entry-card__thumb--empty';
      ph.textContent = 'no photo';
      card.appendChild(ph);
    }

    const body = document.createElement('div');
    body.className = 'entry-card__body';
    const bf = entry.bodyfatPct != null ? ` · ${entry.bodyfatPct}% bf` : '';
    body.innerHTML = `
      <div class="entry-card__top">
        <span class="entry-card__date">${fmtDate(entry.date)}</span>
        <span class="entry-card__weight">${entry.weightLb} lb</span>
      </div>
      <div class="entry-card__meta">${to12h(entry.time)} · ${entry.fedState} · ${entry.pose}${bf}</div>
      <div class="entry-card__badges"></div>`;
    if (entry.offProtocol) {
      const badge = document.createElement('span');
      badge.className = 'badge';
      badge.textContent = entry.deviations.join(', ');
      body.querySelector('.entry-card__badges').appendChild(badge);
    }
    card.appendChild(body);

    const del = document.createElement('button');
    del.className = 'entry-card__del';
    del.setAttribute('aria-label', 'Delete entry');
    del.textContent = '🗑';
    del.onclick = () => confirmDelete(entry);
    card.appendChild(del);

    list.appendChild(card);
  });
}

function confirmDelete(entry) {
  modal({
    message: `Delete the entry from ${fmtDate(entry.date)}? This can't be undone.`,
    actions: [
      { label: 'Cancel' },
      { label: 'Delete', variant: 'danger', onClick: async () => {
        await entryDelete(entry.id);
        renderTimeline();
      } },
    ],
  });
}

/* ============================================================
 * Compare — the most important screen
 * ==========================================================*/
function entryLabel(entry) {
  return `${fmtDateShort(entry.date)} · ${entry.weightLb}lb${entry.offProtocol ? ' △' : ''}`;
}

async function renderCompare() {
  const entries = await entriesAll();
  const empty = $('#compare-empty');
  const panes = $('#compare-panes');
  const banner = $('#compare-banner');
  const selA = $('#compare-a');
  const selB = $('#compare-b');

  if (entries.length < 2) {
    empty.hidden = false;
    panes.innerHTML = '';
    banner.innerHTML = '';
    selA.innerHTML = ''; selB.innerHTML = '';
    return;
  }
  empty.hidden = true;

  const prevA = selA.value, prevB = selB.value;
  const opts = entries.map((e) => `<option value="${e.id}">${escapeHTML(entryLabel(e))}</option>`).join('');
  selA.innerHTML = opts;
  selB.innerHTML = opts;
  // default: newest as A, next as B
  selA.value = entries.some((e) => e.id === prevA) ? prevA : entries[0].id;
  selB.value = entries.some((e) => e.id === prevB) ? prevB : entries[1].id;

  drawCompare(entries);
}

function conditionsMatch(a, b) {
  return a.date && b.date
    && parseLocalDate(a.date).getDay() === parseLocalDate(b.date).getDay()
    && a.fedState === b.fedState
    && a.pose === b.pose;
}

async function drawCompare(entries) {
  const panes = $('#compare-panes');
  const banner = $('#compare-banner');
  const a = entries.find((e) => e.id === $('#compare-a').value);
  const b = entries.find((e) => e.id === $('#compare-b').value);
  if (!a || !b) return;

  // Banner: are these two comparable?
  const same = conditionsMatch(a, b);
  const bothOn = !a.offProtocol && !b.offProtocol;
  if (same && bothOn) {
    banner.className = 'compare-banner compare-banner--same';
    banner.textContent = 'Same conditions on both. This difference is real.';
  } else if (same && !bothOn) {
    banner.className = 'compare-banner';
    banner.textContent = 'Day, fed state, and pose match — but at least one was flagged off-protocol (time window). Read the difference with that in mind.';
  } else {
    banner.className = 'compare-banner';
    banner.textContent = 'These were shot under different conditions — the difference you\'re seeing may not be real.';
  }

  panes.innerHTML = '';
  panes.appendChild(comparePane(a, b));
  panes.appendChild(comparePane(b, a));
}

/* Render one pane; `other` is used to highlight fields that differ. */
function comparePane(entry, other) {
  const pane = document.createElement('div');
  pane.className = 'compare-pane';

  const photos = document.createElement('div');
  photos.className = 'compare-pane__photos';
  const present = PHOTO_SLOTS.filter((s) => entry.photos && entry.photos[s]);
  if (present.length === 0) {
    const ph = document.createElement('div');
    ph.className = 'compare-pane__photo compare-pane__photo--empty';
    ph.textContent = 'no photo';
    photos.appendChild(ph);
  } else {
    present.forEach((s) => {
      const img = document.createElement('img');
      img.className = 'compare-pane__photo';
      img.src = objURL(entry.photos[s]);
      img.alt = s;
      photos.appendChild(img);
    });
  }
  pane.appendChild(photos);

  const dow = DAYS[parseLocalDate(entry.date).getDay()];
  const info = document.createElement('div');
  info.className = 'compare-pane__info';
  const diff = (cond) => cond ? ' v--off' : '';
  const rows = [
    ['Date', `${dow.slice(0, 3)} ${fmtDateShort(entry.date)}`, false],
    ['Time', to12h(entry.time), false],
    ['Weight', `${entry.weightLb} lb`, entry.weightLb !== other.weightLb],
    ['Fed', entry.fedState, entry.fedState !== other.fedState],
    ['Pose', entry.pose, entry.pose !== other.pose],
  ];
  if (entry.bodyfatPct != null || other.bodyfatPct != null) {
    rows.push(['Bodyfat', entry.bodyfatPct != null ? `${entry.bodyfatPct}%` : '—', false]);
  }
  const ffmi = computeFFMI(entry.weightLb, entry.bodyfatPct, state.heightCm);
  if (ffmi != null) rows.push(['FFMI', String(ffmi), false]);

  info.innerHTML = rows.map(([k, v, d]) =>
    `<div class="row"><span class="k">${k}</span><span class="v${diff(d)}">${escapeHTML(String(v))}</span></div>`
  ).join('');

  if (entry.offProtocol) {
    const badgeRow = document.createElement('div');
    badgeRow.className = 'row';
    badgeRow.innerHTML = `<span class="k">Flags</span><span class="v v--off">${escapeHTML(entry.deviations.join(', '))}</span>`;
    info.appendChild(badgeRow);
  }
  pane.appendChild(info);
  return pane;
}

/* ============================================================
 * Trend — weight over time
 * ==========================================================*/
async function renderTrend() {
  const chart = $('#trend-chart');
  const empty = $('#trend-empty');
  const all = await entriesAll();
  const entries = all
    .filter((e) => typeof e.weightLb === 'number')
    .sort((a, b) => (a.datetime || '').localeCompare(b.datetime || '')); // oldest -> newest

  if (entries.length === 0) {
    chart.innerHTML = '';
    empty.hidden = false;
    return;
  }
  empty.hidden = true;
  chart.innerHTML = buildTrendSVG(entries);
}

function movingAverage(values, window) {
  return values.map((_, i) => {
    const start = Math.max(0, i - window + 1);
    const slice = values.slice(start, i + 1);
    return slice.reduce((s, v) => s + v, 0) / slice.length;
  });
}

function buildTrendSVG(entries) {
  const W = 640, H = 320;
  const padL = 44, padR = 16, padT = 16, padB = 40;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const weights = entries.map((e) => e.weightLb);
  let min = Math.min(...weights);
  let max = Math.max(...weights);
  if (min === max) { min -= 1; max += 1; }
  const range = max - min;
  min -= range * 0.1;
  max += range * 0.1;

  const n = entries.length;
  const x = (i) => padL + (n === 1 ? plotW / 2 : (i / (n - 1)) * plotW);
  const y = (w) => padT + plotH - ((w - min) / (max - min)) * plotH;

  // gridlines / y labels (4 steps)
  let grid = '';
  const steps = 4;
  for (let s = 0; s <= steps; s++) {
    const val = min + (max - min) * (s / steps);
    const gy = y(val);
    grid += `<line x1="${padL}" y1="${gy.toFixed(1)}" x2="${W - padR}" y2="${gy.toFixed(1)}" stroke="#2a3038" stroke-width="1"/>`;
    grid += `<text x="${padL - 8}" y="${(gy + 4).toFixed(1)}" fill="#6b7480" font-size="11" text-anchor="end">${val.toFixed(1)}</text>`;
  }

  // moving average path
  const avg = movingAverage(weights, 7);
  const avgPath = avg.map((w, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(w).toFixed(1)}`).join(' ');

  // raw line
  const rawPath = weights.map((w, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(w).toFixed(1)}`).join(' ');

  // points: solid on-protocol, hollow off-protocol
  let points = '';
  entries.forEach((e, i) => {
    const cx = x(i).toFixed(1), cy = y(e.weightLb).toFixed(1);
    if (e.offProtocol) {
      points += `<circle cx="${cx}" cy="${cy}" r="4.5" fill="#0d0f12" stroke="#d9a441" stroke-width="2"/>`;
    } else {
      points += `<circle cx="${cx}" cy="${cy}" r="4.5" fill="#5aa9ff"/>`;
    }
  });

  // x labels: first, middle, last (avoid clutter)
  let xlabels = '';
  const idxs = n <= 3 ? entries.map((_, i) => i) : [0, Math.floor((n - 1) / 2), n - 1];
  [...new Set(idxs)].forEach((i) => {
    const anchor = i === 0 ? 'start' : (i === n - 1 ? 'end' : 'middle');
    xlabels += `<text x="${x(i).toFixed(1)}" y="${H - 14}" fill="#6b7480" font-size="11" text-anchor="${anchor}">${escapeHTML(fmtDateShort(entries[i].date))}</text>`;
  });

  return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="Weight over time">
    ${grid}
    <path d="${rawPath}" fill="none" stroke="#3a4a5e" stroke-width="1.5"/>
    <path d="${avgPath}" fill="none" stroke="#98a2ad" stroke-width="2" stroke-dasharray="5 4"/>
    ${points}
    ${xlabels}
  </svg>`;
}

/* ============================================================
 * Settings — height, export, import
 * ==========================================================*/
function renderSettings() {
  const unit = $('#s-height-unit').value || 'cm';
  if (state.heightCm != null) $('#s-height').value = cmToUnit(state.heightCm, unit);
  $('#data-status').textContent = '';
}

async function saveHeight() {
  const cm = heightToCm($('#s-height').value, $('#s-height-unit').value);
  state.heightCm = cm;
  await metaSet('heightCm', cm);
  $('#data-status').textContent = cm != null ? 'Height saved.' : 'Height cleared.';
}

async function exportData() {
  const status = $('#data-status');
  status.textContent = 'Preparing export…';
  const entries = await entriesAll();
  const exported = [];
  for (const e of entries) {
    const photos = {};
    for (const slot of PHOTO_SLOTS) {
      if (e.photos && e.photos[slot]) photos[slot] = await blobToDataURL(e.photos[slot]);
    }
    exported.push({ ...e, photos });
  }
  const payload = {
    app: 'condition-log',
    version: 1,
    exportedAt: new Date().toISOString(),
    protocol: state.protocol,
    heightCm: state.heightCm,
    entries: exported,
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `condition-log-${todayISO()}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  status.textContent = `Exported ${entries.length} entr${entries.length === 1 ? 'y' : 'ies'}.`;
}

function importData(file) {
  const status = $('#data-status');
  const reader = new FileReader();
  reader.onload = async () => {
    let payload;
    try {
      payload = JSON.parse(reader.result);
    } catch {
      status.textContent = 'That file is not valid JSON.';
      return;
    }
    if (!payload || payload.app !== 'condition-log' || !Array.isArray(payload.entries)) {
      status.textContent = 'That does not look like a Condition Log export.';
      return;
    }
    modal({
      message: `Import ${payload.entries.length} entries? This replaces everything currently on this device.`,
      actions: [
        { label: 'Cancel' },
        { label: 'Replace all', variant: 'primary', onClick: () => doImport(payload) },
      ],
    });
  };
  reader.readAsText(file);
}

async function doImport(payload) {
  const status = $('#data-status');
  status.textContent = 'Importing…';
  await entriesClear();
  for (const e of payload.entries) {
    const photos = {};
    for (const slot of PHOTO_SLOTS) {
      if (e.photos && e.photos[slot]) {
        try { photos[slot] = await dataURLToBlob(e.photos[slot]); } catch { /* skip bad image */ }
      }
    }
    const entry = { ...e, photos };
    if (!entry.datetime) entry.datetime = `${entry.date}T${entry.time || '00:00'}`;
    if (!entry.id) entry.id = (crypto.randomUUID ? crypto.randomUUID() : String(Date.now() + Math.random()));
    await entryPut(entry);
  }
  if (payload.protocol) { state.protocol = payload.protocol; await metaSet('protocol', payload.protocol); }
  if (payload.heightCm != null) { state.heightCm = payload.heightCm; await metaSet('heightCm', payload.heightCm); }
  renderProtocolBar();
  status.textContent = `Imported ${payload.entries.length} entries.`;
}

/* ============================================================
 * Wire up
 * ==========================================================*/
function wireEvents() {
  $('#protocol-form').addEventListener('submit', setupSubmit);
  $('#edit-protocol-btn').addEventListener('click', () => {
    loadProtocolIntoForm();
    showView('setup');
  });

  $('#entry-form').addEventListener('submit', entrySubmit);
  ['#e-date', '#e-time', '#e-fed', '#e-pose'].forEach((sel) =>
    $(sel).addEventListener('change', updateEntryPreview));
  $$('.photo-slot input').forEach(wirePhotoInput);

  $('#compare-a').addEventListener('change', async () => drawCompare(await entriesAll()));
  $('#compare-b').addEventListener('change', async () => drawCompare(await entriesAll()));

  $$('.tab').forEach((t) => t.addEventListener('click', () => showView(t.dataset.view)));

  $('#save-height-btn').addEventListener('click', saveHeight);
  $('#export-btn').addEventListener('click', exportData);
  $('#import-input').addEventListener('change', (e) => {
    if (e.target.files[0]) importData(e.target.files[0]);
    e.target.value = '';
  });

  $('#modal-overlay').addEventListener('click', (e) => {
    if (e.target === $('#modal-overlay')) $('#modal-overlay').hidden = true;
  });
}

async function init() {
  wireEvents();
  state.protocol = await metaGet('protocol');
  state.heightCm = await metaGet('heightCm');
  renderProtocolBar();

  if (state.protocol) {
    $('#tabbar').hidden = false;
    setEntryDefaults();
    showView('log');
  } else {
    showView('setup');
  }
}

init();
