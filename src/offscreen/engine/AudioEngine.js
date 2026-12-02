import { sanitizeSettings } from '../../shared/settings.js';
import { createEqualizer } from './effects/equalizer.js';
import { createMaster } from './effects/master.js';
import { createPan } from './effects/pan.js';
import { createPitch, PITCH_WORKLET_URL } from './effects/pitch.js';
import { createReverb } from './effects/reverb.js';
import { createMeter } from './meter.js';

const PCM_TAP_URL = new URL('../worklets/pcm-tap.worklet.js', import.meta.url).href;
const PCM_TAP_PROCESSOR = 'dragon-pcm-tap';

// Un solo motor para todas las pestañas capturadas:
//   pestañas → bus → EQ → pitch → paneo → reverb → master → altavoces
//                                                        ├→ medidor
//                                                        └→ grabadora
export class AudioEngine {
  constructor({ onTabEnded } = {}) {
    this.ctx = null;
    this.chain = [];
    this.tabs = new Map();
    this.settings = sanitizeSettings();
    this.onTabEnded = onTabEnded;
    this.ready = null;
  }

  init() {
    this.ready ??= this.#build();
    return this.ready;
  }

  async #build() {
    const ctx = new AudioContext({ latencyHint: 'interactive' });
    let workletReady = true;
    try {
      await ctx.audioWorklet.addModule(PITCH_WORKLET_URL);
    } catch (e) {
      workletReady = false;
      console.warn('[DragonAudio] pitch no disponible', e);
    }
    this.tapReady = await ctx.audioWorklet.addModule(PCM_TAP_URL).then(() => true, (e) => {
      console.warn('[DragonAudio] grabación WAV/MP3 no disponible', e);
      return false;
    });

    this.ctx = ctx;
    this.bus = ctx.createGain();
    this.chain = [
      createEqualizer(ctx),
      createPitch(ctx, workletReady),
      createPan(ctx),
      createReverb(ctx, this.settings.reverb.decay),
      createMaster(ctx),
    ];
    this.meter = createMeter(ctx);

    this.chain.reduce((prev, fx) => (prev.connect(fx.input), fx.output), this.bus);
    const out = this.chain[this.chain.length - 1].output;
    out.connect(ctx.destination);
    out.connect(this.meter.input);
    this.#apply();
  }

  async addTab(tabId, streamId, { video = false } = {}) {
    await this.init();
    if (this.tabs.has(tabId)) return;

    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId } },
      video: video
        ? { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId, maxWidth: 1920, maxHeight: 1080, maxFrameRate: 30 } }
        : false,
    });
    const source = this.ctx.createMediaStreamSource(stream);
    source.connect(this.bus);
    this.tabs.set(tabId, { stream, source });

    stream.getAudioTracks().forEach((track) => {
      track.addEventListener('ended', () => {
        this.removeTab(tabId);
        this.onTabEnded?.(tabId);
      });
    });
    if (this.ctx.state === 'suspended') await this.ctx.resume();
  }

  removeTab(tabId) {
    const tab = this.tabs.get(tabId);
    if (!tab) return;
    tab.source.disconnect();
    tab.stream.getTracks().forEach((t) => t.stop());
    this.tabs.delete(tabId);
  }

  setSettings(settings) {
    this.settings = sanitizeSettings(settings);
    this.#apply();
  }

  #apply() {
    if (!this.ctx) return;
    const { bypass } = this.settings;
    this.chain.forEach((fx) => fx.update(this.settings, bypass));
  }

  // Salida final (con efectos) como MediaStream para MediaRecorder.
  recordStream() {
    if (!this.recDest) {
      this.recDest = this.ctx.createMediaStreamDestination();
      this.chain[this.chain.length - 1].output.connect(this.recDest);
    }
    return this.recDest.stream;
  }

  get sampleRate() {
    return this.ctx.sampleRate;
  }

  // Salida final como PCM estéreo. stop() resuelve tras el último bloque.
  pcmTap(onBlock) {
    if (!this.tapReady) throw new Error('PCM recorder not available');
    const node = new AudioWorkletNode(this.ctx, PCM_TAP_PROCESSOR, {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      channelCount: 2,
      channelCountMode: 'explicit',
    });
    const out = this.chain[this.chain.length - 1].output;
    let ended;
    const done = new Promise((resolve) => { ended = resolve; });
    node.port.onmessage = ({ data }) => {
      if (data.left.length) onBlock(data.left, data.right);
      if (data.last) ended();
    };
    out.connect(node);
    node.connect(this.ctx.destination);
    return {
      stop: async () => {
        node.port.postMessage('stop');
        await done;
        out.disconnect(node);
        node.disconnect();
      },
    };
  }

  videoTrack(tabId) {
    return this.tabs.get(tabId)?.stream.getVideoTracks()[0] ?? null;
  }

  dropVideo(tabId) {
    const stream = this.tabs.get(tabId)?.stream;
    stream?.getVideoTracks().forEach((t) => { t.stop(); stream.removeTrack(t); });
  }

  get tabIds() {
    return [...this.tabs.keys()];
  }

  readLevels() {
    return this.meter ? this.meter.read() : [0, 0];
  }

  async dispose() {
    this.tabIds.forEach((id) => this.removeTab(id));
    await this.ctx?.close().catch(() => {});
    this.ctx = null;
    this.recDest = null;
    this.ready = null;
  }
}
