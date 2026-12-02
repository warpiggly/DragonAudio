import { createEncoder } from './encoders.js';

// Grabadora: una sola grabación a la vez.
//  · video → MediaRecorder (imagen de la pestaña + audio con efectos), MP4 o WebM.
//  · audio → PCM del motor codificado a WAV o MP3.
const VIDEO_MIME = [
  'video/mp4;codecs=avc1,mp4a.40.2',
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm',
];

const pad = (n) => String(n).padStart(2, '0');

function stamp(d = new Date()) {
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

function videoSession(video, audio) {
  const mimeType = VIDEO_MIME.find((t) => MediaRecorder.isTypeSupported(t)) ?? '';
  const rec = new MediaRecorder(new MediaStream([video, ...audio.getAudioTracks()]), {
    mimeType,
    audioBitsPerSecond: 192_000,
    videoBitsPerSecond: 6_000_000,
  });
  const chunks = [];
  const stopped = new Promise((resolve) => { rec.onstop = resolve; });
  rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  rec.start(1000);
  return {
    async stop() {
      rec.stop();
      await stopped;
      const type = rec.mimeType || mimeType;
      return { blob: new Blob(chunks, { type }), ext: type.startsWith('video/mp4') ? 'mp4' : 'webm' };
    },
  };
}

function audioSession(engine, format) {
  const encoder = createEncoder(format, engine.sampleRate);
  const tap = engine.pcmTap((left, right) => encoder.push(left, right));
  return {
    async stop() {
      await tap.stop();
      return { blob: encoder.finish(), ext: encoder.ext };
    },
  };
}

export class Recorder {
  constructor({ engine, save, onDone }) {
    this.engine = engine;
    this.session = null;
    this.info = null;
    this.saving = false;
    this.save = save;
    this.onDone = onDone;
  }

  get busy() {
    return Boolean(this.session) || this.saving;
  }

  get state() {
    const { tabId, mode, format, startedAt } = this.info ?? {};
    return { active: Boolean(this.session) && !this.saving, saving: this.saving, tabId, mode, format, startedAt };
  }

  start({ tabId, mode, format, name, video }) {
    if (this.busy) throw new Error('Recording already in progress');
    this.session = mode === 'video'
      ? videoSession(video, this.engine.recordStream())
      : audioSession(this.engine, format);
    const safeName = String(name || 'tab').replace(/[^\w.-]+/g, '_').slice(0, 60);
    this.info = { tabId, mode, format, startedAt: Date.now(), base: `DragonAudio/dragon-${safeName}-${stamp()}` };
  }

  stop(tabId) {
    if (!this.session || this.saving || (tabId != null && this.info.tabId !== tabId)) return false;
    this.saving = true;
    this.#finish();
    return true;
  }

  async #finish() {
    const info = this.info;
    let url = null;
    try {
      const { blob, ext } = await this.session.stop();
      url = URL.createObjectURL(blob);
      await this.save(url, `${info.base}.${ext}`);
    } catch (e) {
      console.error('[DragonAudio] no se pudo guardar la grabación', e);
    } finally {
      if (url) URL.revokeObjectURL(url);
      this.session = null;
      this.info = null;
      this.saving = false;
      this.onDone?.(info);
    }
  }
}
