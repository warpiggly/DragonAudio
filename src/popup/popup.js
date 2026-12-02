import { DEFAULT_SETTINGS, EQ_BANDS, METER_PORT, MODULES, MSG, RANGE, TARGET } from '../shared/constants.js';
import { loadSettings, saveSettings } from '../shared/settings.js';
import { travelToVolume, volumeToTravel, volumeZone } from '../shared/volume.js';
import { setLang, t, translateDom } from './i18n.js';
import { startMagic } from './magic.js';
import { createFader } from './ui/fader.js';
import { createKnob } from './ui/knob.js';
import { createMeter } from './ui/meter.js';
import { addScrews } from './ui/rack.js';

const $ = (id) => document.getElementById(id);
const root = document.documentElement;
const app = $('app');
const ui = {
  power: $('powerBtn'),
  host: $('tabHost'),
  state: $('tabState'),
  volume: $('volumeKnob'),
  mute: $('muteBtn'),
  unity: $('unityBtn'),
  eq: $('eq'),
  eqReset: $('eqReset'),
  fx: $('fx'),
  bypass: $('bypassBtn'),
  auto: $('autoCapture'),
  langSeg: $('langSeg'),
  theme: $('themeBtn'),
  reset: $('resetBtn'),
  notice: $('notice'),
  stars: document.querySelector('.stars'),
  starBtns: Array.from(document.querySelectorAll('.star')),
  viewPanels: Array.from(document.querySelectorAll('[data-view-panel]')),
  presets: $('presets'),
  aboutVersion: $('aboutVersion'),
  recPanel: $('recPanel'),
  recBtn: $('recBtn'),
  recTime: $('recTime'),
  recState: $('recState'),
  recModeSeg: $('recModeSeg'),
  recFormatSeg: $('recFormatSeg'),
  slots: $('slots'),
  shelf: $('moduleShelf'),
};

// Tarjetas de módulo (montadas una vez) y tarjetas de slot vacío (una por slot).
const moduleCards = Object.fromEntries(
  MODULES.map((id) => [id, ui.shelf.querySelector(`[data-module="${id}"]`)]));
const emptyCards = [];

// Presets: cada uno es un parche de settings. Se aplican tal cual con commit().
const PRESETS = [
  {
    id: 'flat',
    glyph: '平',
    patch: { volume: 100, muted: false, bypass: false, eq: [0, 0, 0, 0, 0], pitch: 0, pan: 0, reverb: { mix: 0, decay: 2 } },
  },
  {
    id: 'vocal',
    glyph: '聲',
    patch: { volume: 110, muted: false, bypass: false, eq: [-2, 0, 3, 2, 0], pitch: 0, pan: 0, reverb: { mix: 10, decay: 1.5 } },
  },
  {
    id: 'cinema',
    glyph: '影',
    patch: { volume: 130, muted: false, bypass: false, eq: [3, 0, 0, 1, 3], pitch: 0, pan: 0, reverb: { mix: 25, decay: 3 } },
  },
  {
    id: 'night',
    glyph: '夜',
    patch: { volume: 75, muted: false, bypass: false, eq: [2, 1, 0, -2, -3], pitch: 0, pan: 0, reverb: { mix: 5, decay: 2 } },
  },
];

// Páginas donde Chrome no deja capturar audio.
const BLOCKED_URL = /^(chrome|edge|brave|opera|about|devtools|view-source|chrome-extension):|^https:\/\/(chromewebstore\.google\.com|chrome\.google\.com\/webstore)/i;
const UI_PREFS_KEY = 'dragonAudio.ui';
const REC_TICK_MS = 500;

let settings = { ...DEFAULT_SETTINGS };
let tab = null;
let capturing = false;
let captureState = 'idle';
let engineAlive = false;
let meterPort = null;
let notice = null;
let recording = null;
let recBusy = false;
let recTimer = 0;
let blocked = false;
const controls = {};

const toBackground = (type, payload = {}) =>
  chrome.runtime.sendMessage({ target: TARGET.BACKGROUND, type, ...payload });

// ── Configuración → motor + almacenamiento (una vez por frame) ──
let frame = 0;
function commit(patch) {
  settings = { ...settings, ...patch };
  renderToggles();
  if (frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    saveSettings(settings).catch(() => {});
    if (engineAlive) {
      chrome.runtime
        .sendMessage({ target: TARGET.OFFSCREEN, type: MSG.ENGINE_SETTINGS, settings })
        .catch(() => {});
    }
  });
}

// ── Controles ──
const signed = (v, unit = '') => (v > 0 ? `+${v}${unit}` : `${v}${unit}`);

function knobTitle(label, format, value) {
  return t('knob.hint', { label, value: format(value) });
}

function fxKnob(labelKey, opts) {
  const label = t(labelKey);
  const defaultValue = opts.defaultValue ?? 0;
  return createKnob(ui.fx, { ...opts, label, title: knobTitle(label, opts.format, defaultValue) });
}

function buildControls() {
  ui.volume.replaceChildren();
  ui.eq.replaceChildren();
  ui.fx.replaceChildren();

  const volumeFormat = (v) => `${v} %`;
  controls.volume = createKnob(ui.volume, {
    label: t('volume.aria'),
    title: knobTitle(t('volume.aria'), volumeFormat, RANGE.volume.unity),
    min: RANGE.volume.min,
    max: RANGE.volume.max,
    wheelStep: 5,
    value: settings.volume,
    defaultValue: RANGE.volume.unity,
    size: 120,
    center: true,
    ticks: [0, 100, 300, 600],
    toTravel: volumeToTravel,
    fromTravel: travelToVolume,
    zoneOf: volumeZone,
    format: volumeFormat,
    readout: (v) => `<b>${v}</b><small>${t(`zone.${volumeZone(v)}`)}</small>`,
    onInput: (volume) => commit({ volume }),
  });

  controls.eq = EQ_BANDS.map((band, i) =>
    createFader(ui.eq, {
      label: band.label,
      title: t('eq.hint', { label: band.label }),
      min: RANGE.eq.min,
      max: RANGE.eq.max,
      value: settings.eq[i],
      onInput: (gain) => {
        const eq = [...settings.eq];
        eq[i] = gain;
        commit({ eq });
      },
    }));

  controls.pitch = fxKnob('fx.pitch', {
    ...RANGE.pitch,
    value: settings.pitch,
    bipolar: true,
    format: (v) => (v === 0 ? '0 st' : signed(v, ' st')),
    onInput: (pitch) => commit({ pitch }),
  });

  controls.pan = fxKnob('fx.pan', {
    ...RANGE.pan,
    wheelStep: 5,
    value: settings.pan,
    bipolar: true,
    format: (v) => (v === 0 ? t('pan.center') : v < 0 ? `${t('pan.left')} ${-v}` : `${t('pan.right')} ${v}`),
    onInput: (pan) => commit({ pan }),
  });

  controls.reverbMix = fxKnob('fx.reverb', {
    ...RANGE.reverbMix,
    wheelStep: 5,
    value: settings.reverb.mix,
    format: (v) => `${v} %`,
    onInput: (mix) => commit({ reverb: { ...settings.reverb, mix } }),
  });

  controls.reverbDecay = fxKnob('fx.room', {
    ...RANGE.reverbDecay,
    step: 0.1,
    value: settings.reverb.decay,
    defaultValue: DEFAULT_SETTINGS.reverb.decay,
    format: (v) => `${v.toFixed(1)} s`,
    onInput: (decay) => commit({ reverb: { ...settings.reverb, decay } }),
  });
}

function syncControls() {
  controls.volume.set(settings.volume);
  controls.eq.forEach((f, i) => f.set(settings.eq[i]));
  controls.pitch.set(settings.pitch);
  controls.pan.set(settings.pan);
  controls.reverbMix.set(settings.reverb.mix);
  controls.reverbDecay.set(settings.reverb.decay);
  renderToggles();
}

function renderToggles() {
  ui.mute.setAttribute('aria-pressed', settings.muted);
  ui.volume.classList.toggle('is-muted', settings.muted);
  ui.bypass.setAttribute('aria-pressed', !settings.bypass);
  ui.fx.classList.toggle('is-off', settings.bypass);
  ui.eq.classList.toggle('is-off', settings.bypass);
  ui.auto.checked = settings.autoCapture;
  markActivePreset();
}

// ── Vistas (3 estrellas) ────────────────────────────────
function switchView(view) {
  if (!view || app.dataset.view === view) return;
  app.dataset.view = view;
  ui.starBtns.forEach((btn) => {
    const active = btn.dataset.view === view;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', active);
  });
  ui.viewPanels.forEach((panel) => {
    panel.hidden = panel.dataset.viewPanel !== view;
  });
}

// ── Presets ─────────────────────────────────────────────
function buildPresets() {
  if (!ui.presets) return;
  ui.presets.replaceChildren();
  for (const preset of PRESETS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'preset';
    btn.dataset.preset = preset.id;
    btn.setAttribute('aria-pressed', 'false');
    btn.innerHTML = `
      <span class="preset__glyph" aria-hidden="true">${preset.glyph}</span>
      <span class="preset__name" data-i18n="presets.${preset.id}"></span>
      <span class="preset__desc" data-i18n="presets.${preset.id}.desc"></span>
    `;
    btn.addEventListener('click', () => applyPreset(preset));
    ui.presets.appendChild(btn);
  }
  translateDom(ui.presets);
  markActivePreset();
}

function applyPreset(preset) {
  const patch = structuredClone(preset.patch);
  commit(patch);
  syncControls();
}

function presetMatches(preset) {
  const p = preset.patch;
  if (settings.volume !== p.volume) return false;
  if (settings.muted !== p.muted) return false;
  if (settings.bypass !== p.bypass) return false;
  if (settings.pitch !== p.pitch) return false;
  if (settings.pan !== p.pan) return false;
  if (settings.reverb.mix !== p.reverb.mix) return false;
  if (settings.reverb.decay !== p.reverb.decay) return false;
  for (let i = 0; i < p.eq.length; i++) {
    if (settings.eq[i] !== p.eq[i]) return false;
  }
  return true;
}

function markActivePreset() {
  if (!ui.presets) return;
  const buttons = ui.presets.querySelectorAll('.preset');
  buttons.forEach((btn) => {
    const preset = PRESETS.find((p) => p.id === btn.dataset.preset);
    btn.setAttribute('aria-pressed', preset && presetMatches(preset) ? 'true' : 'false');
  });
}

// ── Tema e idioma ──
function rememberUiPrefs() {
  try {
    localStorage.setItem(UI_PREFS_KEY, JSON.stringify({ theme: settings.theme, lang: settings.lang }));
  } catch (_) { /* opcional: solo evita el parpadeo del tema */ }
}

function applyTheme() {
  root.dataset.theme = settings.theme;
  ui.theme.title = t(settings.theme === 'dark' ? 'theme.toLight' : 'theme.toDark');
  ui.theme.setAttribute('aria-label', ui.theme.title);
}

function applyLang() {
  setLang(settings.lang);
  translateDom();
  ui.langSeg.querySelectorAll('[data-lang]').forEach((b) => {
    b.setAttribute('aria-checked', b.dataset.lang === settings.lang);
  });
  applyTheme();
  setCaptureUi(captureState);
  renderSlots();
  renderRec();
  renderNotice();
}

// ── Captura ──
function setCaptureUi(state) {
  captureState = state;
  app.dataset.capture = state;
  ui.power.setAttribute('aria-pressed', state === 'on');
  ui.power.title = t(state === 'on' ? 'power.turnOff' : 'power.turnOn');
  ui.state.textContent = t(`capture.${state}`);
}

function showNotice(key, params = {}, tone = 'error') {
  notice = { key, params, tone };
  renderNotice();
}

function hideNotice() {
  notice = null;
  renderNotice();
}

function renderNotice() {
  ui.notice.hidden = !notice;
  if (!notice) return;
  ui.notice.textContent = t(notice.key, notice.params);
  ui.notice.dataset.tone = notice.tone;
}

function showError(e) {
  const msg = String(e?.message || e);
  if (/active stream/i.test(msg)) showNotice('error.busy');
  else if (/invoked|activeTab|permission/i.test(msg)) showNotice('error.invoke');
  else showNotice('error.generic', { msg });
}

async function refreshStatus() {
  const res = await toBackground(MSG.STATUS).catch(() => null);
  const tabs = res?.tabs ?? [];
  engineAlive = tabs.length > 0;
  capturing = tabs.includes(tab?.id);
  if (!blocked) setCaptureUi(capturing ? 'on' : 'idle');
  setRec(res?.rec);
}

async function startCapture() {
  setCaptureUi('busy');
  hideNotice();
  try {
    await saveSettings(settings);
    const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
    const res = await toBackground(MSG.CAPTURE_START, { tabId: tab.id, streamId });
    if (!res?.ok) throw new Error(res?.error || 'empty response');
    capturing = true;
    engineAlive = true;
    setCaptureUi('on');
    connectMeter();
  } catch (e) {
    capturing = false;
    setCaptureUi('idle');
    showError(e);
  }
}

async function stopCapture() {
  setCaptureUi('busy');
  const res = await toBackground(MSG.CAPTURE_STOP, { tabId: tab.id }).catch(() => null);
  capturing = false;
  engineAlive = (res?.tabs ?? []).length > 0;
  disconnectMeter();
  setCaptureUi('idle');
  await refreshStatus();
}

// ── Slots ──
function emptyCard(slot) {
  if (emptyCards[slot]) return emptyCards[slot];
  const card = document.createElement('section');
  card.className = 'card card--empty';
  card.dataset.rack = '';
  card.innerHTML = '<header class="card__head"><span class="card__hint" data-i18n="slot.emptyHint"></span></header>';
  addScrews([card]);
  return (emptyCards[slot] = card);
}

function slotPicker(slot, current) {
  const select = document.createElement('select');
  select.className = 'slot-pick';
  select.setAttribute('aria-label', t('slot.aria', { n: slot + 1 }));
  [...MODULES, ''].forEach((id) => select.add(new Option(t(id ? `module.${id}` : 'module.empty'), id)));
  select.value = current ?? '';
  select.addEventListener('change', () => placeModule(slot, select.value || null));
  return select;
}

function renderSlots() {
  const cards = settings.slots.map((id, slot) => {
    const card = id ? moduleCards[id] : emptyCard(slot);
    const head = card.querySelector('.card__head');
    head.querySelector('.slot-pick')?.remove();
    head.prepend(slotPicker(slot, id));
    translateDom(card);
    return card;
  });
  ui.slots.replaceChildren(...cards);
  MODULES.filter((id) => !settings.slots.includes(id)).forEach((id) => ui.shelf.append(moduleCards[id]));
}

// Elegir un módulo que ya está en otro slot los intercambia.
function placeModule(slot, id) {
  const slots = [...settings.slots];
  const from = id ? slots.indexOf(id) : -1;
  if (from >= 0) slots[from] = slots[slot];
  slots[slot] = id;
  commit({ slots });
  renderSlots();
}

// ── Grabadora ──
function setRecPref(patch) {
  if (recording?.active) return;
  commit({ rec: { ...settings.rec, ...patch } });
  renderRec();
}

function recUiState() {
  if (recBusy) return 'busy';
  if (recording?.saving) return 'saving';
  if (recording?.active) return recording.tabId === tab?.id ? 'on' : 'other';
  return 'idle';
}

function formatElapsed(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const mm = String(Math.floor(total / 60) % 60).padStart(2, '0');
  const ss = String(total % 60).padStart(2, '0');
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

function markSeg(seg, attr, value, disabled) {
  seg.querySelectorAll(`[data-${attr}]`).forEach((b) => {
    b.setAttribute('aria-checked', b.dataset[attr] === value);
    b.disabled = disabled;
  });
}

function renderRec() {
  const state = recUiState();
  const live = state === 'on' || state === 'other';
  const mode = live ? recording.mode : settings.rec.mode;
  const format = (live && recording.format) || settings.rec.format;
  ui.recPanel.dataset.rec = state === 'other' ? 'on' : state;
  ui.recPanel.dataset.mode = mode;
  app.dataset.rec = live ? 'on' : 'idle';
  ui.recState.textContent = t(`rec.${state}`);
  ui.recTime.textContent = live ? formatElapsed(Date.now() - recording.startedAt) : '00:00';
  ui.recBtn.title = t(live ? 'rec.stop' : 'rec.start');
  ui.recBtn.setAttribute('aria-label', ui.recBtn.title);
  ui.recBtn.disabled = blocked || state === 'busy' || state === 'saving';
  markSeg(ui.recModeSeg, 'mode', mode, live);
  markSeg(ui.recFormatSeg, 'format', format, live);
}

// Mientras graba: reloj cada medio segundo. Mientras guarda: consulta el estado.
function setRec(next) {
  const wasSaving = recording?.saving;
  recording = next?.active || next?.saving ? next : null;
  if (wasSaving && !recording) showNotice('rec.done', {}, 'info');
  clearInterval(recTimer);
  recTimer = recording ? setInterval(recording.saving ? refreshStatus : renderRec, REC_TICK_MS) : 0;
  renderRec();
}

async function startRec() {
  recBusy = true;
  renderRec();
  hideNotice();
  const wasCapturing = capturing;
  try {
    await saveSettings(settings);
    let streamId;
    // El video exige una captura nueva con imagen: se suelta la de solo audio.
    if (settings.rec.mode === 'video' || !capturing) {
      if (capturing) {
        disconnectMeter();
        await toBackground(MSG.CAPTURE_STOP, { tabId: tab.id, keepAlive: true });
        capturing = false;
      }
      streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
    }
    const res = await toBackground(MSG.REC_START, { tabId: tab.id, streamId, name: hostOf(tab.url) });
    if (!res?.ok) throw new Error(res?.error || 'empty response');
    capturing = true;
    engineAlive = true;
    setCaptureUi('on');
    connectMeter();
    recBusy = false;
    setRec(res.rec);
  } catch (e) {
    recBusy = false;
    showNotice('error.rec', { msg: String(e?.message || e) });
    await refreshStatus();
    if (wasCapturing && !capturing) await startCapture();
    renderRec();
  }
}

async function stopRec() {
  recBusy = true;
  renderRec();
  const res = await toBackground(MSG.REC_STOP).catch(() => null);
  recBusy = false;
  setRec(res?.rec);
}

ui.recBtn.addEventListener('click', () => (recording?.active ? stopRec() : startRec()));
ui.recModeSeg.addEventListener('click', (e) => {
  const mode = e.target.closest('[data-mode]')?.dataset.mode;
  if (mode) setRecPref({ mode });
});
ui.recFormatSeg.addEventListener('click', (e) => {
  const format = e.target.closest('[data-format]')?.dataset.format;
  if (format) setRecPref({ format });
});

// ── Vúmetro ──
const meter = createMeter($('meter'));

function connectMeter() {
  if (meterPort) return;
  meterPort = chrome.runtime.connect({ name: METER_PORT });
  meterPort.onMessage.addListener((levels) => meter.push(levels));
  meterPort.onDisconnect.addListener(() => {
    meterPort = null;
    meter.reset();
  });
}

function disconnectMeter() {
  meterPort?.disconnect();
  meterPort = null;
  meter.reset();
}

// ── Eventos ──
ui.power.addEventListener('click', () => (capturing ? stopCapture() : startCapture()));
ui.mute.addEventListener('click', () => commit({ muted: !settings.muted }));
ui.unity.addEventListener('click', () => {
  controls.volume.set(RANGE.volume.unity);
  commit({ volume: RANGE.volume.unity, muted: false });
});
ui.eqReset.addEventListener('click', () => {
  commit({ eq: DEFAULT_SETTINGS.eq.slice() });
  syncControls();
});
ui.bypass.addEventListener('click', () => commit({ bypass: !settings.bypass }));
ui.auto.addEventListener('change', () => commit({ autoCapture: ui.auto.checked }));
ui.theme.addEventListener('click', () => {
  commit({ theme: settings.theme === 'dark' ? 'light' : 'dark' });
  applyTheme();
  rememberUiPrefs();
});
ui.langSeg.addEventListener('click', (e) => {
  const lang = e.target.closest('[data-lang]')?.dataset.lang;
  if (!lang || lang === settings.lang) return;
  commit({ lang });
  applyLang();
  buildControls();
  rememberUiPrefs();
});
ui.reset.addEventListener('click', () => {
  const { autoCapture, theme, lang, slots, rec } = settings;
  commit({ ...structuredClone(DEFAULT_SETTINGS), autoCapture, theme, lang, slots, rec });
  syncControls();
});

ui.stars?.addEventListener('click', (e) => {
  const view = e.target.closest('[data-view]')?.dataset.view;
  if (view) switchView(view);
});

function hostOf(url) {
  try { return new URL(url).hostname || url; } catch { return '—'; }
}

async function init() {
  addScrews(document.querySelectorAll('[data-rack]'));
  translateDom(ui.shelf);
  startMagic(document.getElementById('magicCanvas'));
  settings = await loadSettings();
  applyLang();
  rememberUiPrefs();
  buildControls();
  buildPresets();
  renderToggles();
  if (ui.aboutVersion) ui.aboutVersion.textContent = chrome.runtime.getManifest().version;

  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  ui.host.textContent = hostOf(tab?.url);

  if (!tab?.id || (tab.url && BLOCKED_URL.test(tab.url))) {
    blocked = true;
    setCaptureUi('blocked');
    ui.power.disabled = true;
    await refreshStatus();
    showNotice('notice.blocked', {}, 'info');
    return;
  }

  await refreshStatus();
  if (capturing) connectMeter();
  else if (settings.autoCapture) await startCapture();
  else showNotice('notice.idle', {}, 'info');
}

init();
