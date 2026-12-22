// MP3 encoding of interleaved 16-bit stereo PCM (stems are stored as MP3 to save space).
// Encoder: LAME compiled to WebAssembly (wasm-media-encoders, MIT; LAME is LGPL).
import { createMp3Encoder } from 'wasm-media-encoders';

/** Samples the decoder outputs before the first real sample (LAME: 576 + 529 decoder delay). */
export const MP3_DELAY = 1105;
const BLOCK = 1152 * 64;

/** An encoder fed piece by piece: add() the PCM in order, then end() gives the whole file. */
export async function mp3Stream(rate, kbps = 256) {
  const enc = await createMp3Encoder();
  enc.configure({ sampleRate: rate, channels: 2, bitrate: kbps });
  const left = new Float32Array(BLOCK); const right = new Float32Array(BLOCK);
  const parts = [];
  return {
    /** @param {Int16Array} pcm interleaved stereo @param {number} from @param {number} to frames */
    add(pcm, from, to) {
      for (let i = from; i < to; i += BLOCK) {
        const n = Math.min(BLOCK, to - i);
        for (let k = 0; k < n; k++) { left[k] = pcm[2 * (i + k)] / 32768; right[k] = pcm[2 * (i + k) + 1] / 32768; }
        parts.push(enc.encode([left.subarray(0, n), right.subarray(0, n)]).slice()); // its buffer is reused
      }
    },
    end() {
      parts.push(enc.finalize().slice());
      const mp3 = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
      let o = 0;
      for (const p of parts) { mp3.set(p, o); o += p.length; }
      return mp3;
    },
  };
}

/** @param {Int16Array} pcm interleaved stereo @param {number} kbps constant bitrate @returns {Promise<Uint8Array>} */
export async function encodeMp3(pcm, rate, kbps = 256) {
  const s = await mp3Stream(rate, kbps);
  s.add(pcm, 0, pcm.length >> 1);
  return s.end();
}
