// Codificadores de audio: PCM estéreo (Float32) → archivo.
// MP3 usa LAME (src/vendor/lamejs, LGPL) cargado como script global en offscreen.html.
const MP3_KBPS = 192;

function toInt16(samples) {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out;
}

// WAV 16 bits: guarda bloques intercalados y arma la cabecera al final.
function createWav(sampleRate) {
  const parts = [];
  let bytes = 0;
  return {
    ext: 'wav',
    push(left, right) {
      const l = toInt16(left);
      const r = toInt16(right);
      const block = new Int16Array(l.length * 2);
      for (let i = 0; i < l.length; i++) {
        block[2 * i] = l[i];
        block[2 * i + 1] = r[i];
      }
      parts.push(block);
      bytes += block.byteLength;
    },
    finish() {
      const h = new DataView(new ArrayBuffer(44));
      const text = (at, s) => [...s].forEach((c, i) => h.setUint8(at + i, c.charCodeAt(0)));
      text(0, 'RIFF');
      h.setUint32(4, 36 + bytes, true);
      text(8, 'WAVE');
      text(12, 'fmt ');
      h.setUint32(16, 16, true);
      h.setUint16(20, 1, true);
      h.setUint16(22, 2, true);
      h.setUint32(24, sampleRate, true);
      h.setUint32(28, sampleRate * 4, true);
      h.setUint16(32, 4, true);
      h.setUint16(34, 16, true);
      text(36, 'data');
      h.setUint32(40, bytes, true);
      return new Blob([h, ...parts], { type: 'audio/wav' });
    },
  };
}

// MP3: codifica mientras graba → memoria baja aunque la grabación sea larga.
function createMp3(sampleRate) {
  if (!globalThis.lamejs?.Mp3Encoder) throw new Error('MP3 encoder not loaded');
  const encoder = new globalThis.lamejs.Mp3Encoder(2, sampleRate, MP3_KBPS);
  const parts = [];
  return {
    ext: 'mp3',
    push(left, right) {
      const chunk = encoder.encodeBuffer(toInt16(left), toInt16(right));
      if (chunk.length) parts.push(chunk);
    },
    finish() {
      const tail = encoder.flush();
      if (tail.length) parts.push(tail);
      return new Blob(parts, { type: 'audio/mpeg' });
    },
  };
}

export function createEncoder(format, sampleRate) {
  return format === 'wav' ? createWav(sampleRate) : createMp3(sampleRate);
}
