import { MSG, TARGET } from '../shared/constants.js';
import { loadSettings } from '../shared/settings.js';
import * as offscreen from './offscreen-client.js';

// Orquesta la captura. El estado real (qué pestañas se capturan) vive en el
// offscreen: el service worker puede dormirse y perder variables en memoria.

async function status() {
  if (!(await offscreen.exists())) return { ok: true, tabs: [] };
  return offscreen.send(MSG.ENGINE_STATUS);
}

async function startCapture(tabId, streamId) {
  await offscreen.ensure();
  const settings = await loadSettings();
  return offscreen.send(MSG.ENGINE_ADD_TAB, { tabId, streamId, settings });
}

async function stopCapture(tabId, keepAlive = false) {
  if (!(await offscreen.exists())) return { ok: true, tabs: [] };
  return offscreen.send(MSG.ENGINE_REMOVE_TAB, { tabId, keepAlive });
}

async function closeIfIdle() {
  const { tabs = [], rec } = await status();
  if (tabs.length === 0 && !rec?.active && !rec?.saving) await offscreen.close();
  return { ok: true };
}

async function startRecording({ tabId, streamId, name }) {
  await offscreen.ensure();
  const settings = await loadSettings();
  const { mode, format } = settings.rec;
  return offscreen.send(MSG.REC_START, { tabId, streamId, mode, format, name, settings });
}

async function stopRecording() {
  if (!(await offscreen.exists())) return { ok: true, tabs: [] };
  return offscreen.send(MSG.REC_STOP);
}

const DOWNLOAD_TIMEOUT_MS = 120_000;

// Responde cuando la descarga termina: el offscreen libera el blob después.
async function download(url, filename) {
  const id = await chrome.downloads.download({ url, filename, conflictAction: 'uniquify' });
  await new Promise((resolve) => {
    const finished = (state) => state && state !== 'in_progress';
    const done = () => {
      chrome.downloads.onChanged.removeListener(onChanged);
      clearTimeout(timer);
      resolve();
    };
    const onChanged = (d) => { if (d.id === id && finished(d.state?.current)) done(); };
    const timer = setTimeout(done, DOWNLOAD_TIMEOUT_MS);
    chrome.downloads.onChanged.addListener(onChanged);
    chrome.downloads.search({ id }).then(([d]) => { if (finished(d?.state)) done(); });
  });
  return { ok: true, id };
}

async function handle(msg) {
  switch (msg.type) {
    case MSG.CAPTURE_START: return startCapture(msg.tabId, msg.streamId);
    case MSG.CAPTURE_STOP:  return stopCapture(msg.tabId, msg.keepAlive);
    case MSG.STATUS:        return status();
    case MSG.ENGINE_IDLE:   return closeIfIdle();
    case MSG.REC_START:     return startRecording(msg);
    case MSG.REC_STOP:      return stopRecording();
    case MSG.REC_SAVE:      return download(msg.url, msg.filename);
    default: return { ok: false, error: `Mensaje desconocido: ${msg.type}` };
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.target !== TARGET.BACKGROUND) return false;
  handle(msg).then(sendResponse, (e) => {
    console.error('[DragonAudio] background', e);
    sendResponse({ ok: false, error: e.message });
  });
  return true;
});

chrome.tabs.onRemoved.addListener((tabId) => {
  stopCapture(tabId).catch(() => {});
});

// Atajo de teclado (Alt+Shift+D): activa/desactiva sin abrir el popup.
chrome.commands.onCommand.addListener(async (command, tab) => {
  if (command !== 'toggle-capture' || !tab?.id) return;
  try {
    const { tabs = [] } = await status();
    if (tabs.includes(tab.id)) {
      await stopCapture(tab.id);
      return;
    }
    const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
    await startCapture(tab.id, streamId);
  } catch (e) {
    console.warn('[DragonAudio] atajo', e);
  }
});
