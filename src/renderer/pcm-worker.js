// Sums decoded channels ([[left, right], …] Float32Arrays) into one stereo 16-bit buffer, off the page's
// thread: the DJ's decks keep their tracks in 16 bits (half the memory of floats).
self.onmessage = (e) => {
  const { id, chans } = e.data;
  try {
    const frames = Math.max(...chans.map(([l]) => l.length));
    // summed in floats, one source at a time (no work per sample but the adds)
    const L = new Float32Array(frames); const R = new Float32Array(frames);
    for (const [a, c] of chans) { const n = a.length; for (let i = 0; i < n; i++) { L[i] += a[i]; R[i] += c[i]; } }
    const data = new Int16Array(frames * 2);
    for (let i = 0, j = 0; i < frames; i++, j += 2) {
      const l = L[i] * 32767; const r = R[i] * 32767;
      data[j] = l > 32767 ? 32767 : l < -32768 ? -32768 : l;
      data[j + 1] = r > 32767 ? 32767 : r < -32768 ? -32768 : r;
    }
    self.postMessage({ id, data: data.buffer, frames }, [data.buffer]);
  } catch (err) { self.postMessage({ id, error: String(err.message ?? err) }); }
};
