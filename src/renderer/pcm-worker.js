// Off the page's thread: sums decoded channels ([[left, right], …] Float32Arrays) into one stereo 16-bit
// buffer (the decks keep their tracks in 16 bits, half the memory of floats), then listens to it: where
// the kicks really fall, the real tempo, how loud it is (study.js), where it is silent (pcm.js).
import { study, listen } from '../shared/study.js';
import { noOffset, powers } from '../shared/pcm.js';

self.onmessage = (e) => {
  const { id, chans, about, rate, from } = e.data;
  try {
    const frames = Math.max(...chans.map(([l]) => l.length));
    // summed in floats, one source at a time (no work per sample but the adds)
    const L = new Float32Array(frames); const R = new Float32Array(frames);
    for (const [a, c] of chans) { const n = a.length; for (let i = 0; i < n; i++) { L[i] += a[i]; R[i] += c[i]; } }
    noOffset(L, rate); noOffset(R, rate);
    const data = new Int16Array(frames * 2);
    for (let i = 0, j = 0; i < frames; i++, j += 2) {
      const l = L[i] * 32767; const r = R[i] * 32767;
      data[j] = l > 32767 ? 32767 : l < -32768 ? -32768 : l;
      data[j + 1] = r > 32767 ? 32767 : r < -32768 ? -32768 : r;
    }
    let heard = null;
    if (about) { try { const S = study(about.t, about.a); heard = S && listen(S, data, rate); } catch (err) { console.warn('listen', err); } } // the track still plays
    self.postMessage({ id, power: powers(data, rate, from), data: data.buffer, frames, heard }, [data.buffer]);
  } catch (err) { self.postMessage({ id, error: String(err.message ?? err) }); }
};
