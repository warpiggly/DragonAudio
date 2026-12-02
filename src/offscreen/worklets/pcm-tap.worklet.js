// Toma el audio final (estéreo) y lo manda al hilo principal en bloques.
// Sin entrada activa manda silencio: la duración del archivo sigue al reloj.
const BLOCK = 4096;

class PcmTap extends AudioWorkletProcessor {
  constructor() {
    super();
    this.left = new Float32Array(BLOCK);
    this.right = new Float32Array(BLOCK);
    this.fill = 0;
    this.running = true;
    this.port.onmessage = (e) => {
      if (e.data !== 'stop') return;
      this.#send(true);
      this.running = false;
    };
  }

  #send(last = false) {
    const left = this.left.slice(0, this.fill);
    const right = this.right.slice(0, this.fill);
    this.port.postMessage({ left, right, last }, [left.buffer, right.buffer]);
    this.fill = 0;
  }

  process(inputs) {
    if (!this.running) return false;
    const [l, r] = inputs[0];
    const frames = l?.length ?? 128;
    for (let i = 0; i < frames; i++) {
      this.left[this.fill] = l ? l[i] : 0;
      this.right[this.fill] = r ? r[i] : l ? l[i] : 0;
      if (++this.fill === BLOCK) this.#send();
    }
    return true;
  }
}

registerProcessor('dragon-pcm-tap', PcmTap);
