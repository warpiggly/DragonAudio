import { METER_PORT, MSG, TARGET } from '../shared/constants.js';
import { AudioEngine } from './engine/AudioEngine.js';
import { Recorder } from './recorder.js';

// Documento oculto y persistente: aquí vive el AudioContext.
// Solo tiene chrome.runtime → la configuración llega por mensajes.
const METER_INTERVAL_MS = 33;

const toBackground = (type, payload = {}) =>
  chrome.runtime.sendMessage({ target: TARGET.BACKGROUND, type, ...payload });

const engine = new AudioEngine({
  onTabEnded: (tabId) => {
    recorder.stop(tabId);
    notifyIfIdle();
  },
});

// El blob debe vivir hasta que la descarga termine: el background responde entonces.
const recorder = new Recorder({
  engine,
  save: async (url, filename) => {
    const res = await toBackground(MSG.REC_SAVE, { url, filename });
    if (!res?.ok) throw new Error(res?.error || 'download failed');
  },
  onDone: ({ tabId }) => {
    engine.dropVideo(tabId);
    notifyIfIdle();
  },
});

function notifyIfIdle() {
  if (engine.tabIds.length > 0 || recorder.busy) return;
  toBackground(MSG.ENGINE_IDLE).catch(() => {});
}

const status = () => ({ ok: true, tabs: engine.tabIds, rec: recorder.state });

async function startRecording({ tabId, streamId, mode, format, name, settings }) {
  if (recorder.busy) throw new Error('Recording already in progress');
  if (settings) engine.setSettings(settings);
  if (streamId) {
    engine.removeTab(tabId);
    await engine.addTab(tabId, streamId, { video: mode === 'video' });
  }
  if (!engine.tabIds.includes(tabId)) throw new Error('Tab is not being captured');
  const video = mode === 'video' ? engine.videoTrack(tabId) : null;
  if (mode === 'video' && !video) throw new Error('No video track');
  recorder.start({ tabId, mode, format, name, video });
  return status();
}

async function handle(msg) {
  switch (msg.type) {
    case MSG.ENGINE_ADD_TAB:
      if (msg.settings) engine.setSettings(msg.settings);
      await engine.addTab(msg.tabId, msg.streamId);
      return status();

    case MSG.ENGINE_REMOVE_TAB:
      recorder.stop(msg.tabId);
      engine.removeTab(msg.tabId);
      if (!msg.keepAlive) notifyIfIdle();
      return status();

    case MSG.ENGINE_SETTINGS:
      engine.setSettings(msg.settings);
      return { ok: true };

    case MSG.ENGINE_STATUS:
      return status();

    case MSG.REC_START:
      return startRecording(msg);

    case MSG.REC_STOP:
      recorder.stop();
      return status();

    default:
      return { ok: false, error: `Mensaje desconocido: ${msg.type}` };
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.target !== TARGET.OFFSCREEN) return false;
  handle(msg).then(sendResponse, (e) => {
    console.error('[DragonAudio] offscreen', e);
    sendResponse({ ok: false, error: e.message });
  });
  return true;
});

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== METER_PORT) return;
  const timer = setInterval(() => port.postMessage(engine.readLevels()), METER_INTERVAL_MS);
  port.onDisconnect.addListener(() => clearInterval(timer));
});
