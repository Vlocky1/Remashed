// The sounds of the project: reads the stems, has them decoded, listened to and brought to the tempo and
// key of the mashup by two workers, and keeps the results as long as they are useful. Everything is asked
// for once; whoever needs it waits for the same work.
import { partsOf } from '../../shared/project.js';

export const RATE = 44100; const ROOM = 700e6; // bytes of sounds kept that the project does not use now
const src = (id, part) => `${id}|${part}`;

export class Bank extends EventTarget {
  /** read(id, part) → the bytes of the file; details(id) → what the collection knows of the track. */
  constructor({ read, details }) {
    super(); this.read = read; this.details = details; this.sources = new Map(); this.made = new Map(); this.waits = new Map(); this.lost = new Map(); this.seq = 0; this.busy = 0; this.homes = new Map(); this.drawn = new Map(); // drawn: what is drawn of each stem, kept when its sound is not
    this.workers = [0, 1].map(() => { const w = new Worker(new URL('./sound-worker.js', import.meta.url), { type: 'module' }); w.onmessage = ({ data }) => { const p = this.waits.get(data.id); this.waits.delete(data.id); if (data.error) p?.[1](new Error(data.error)); else p?.[0](data.result); }; return w; });
    this.decoder = new OfflineAudioContext(2, 1, RATE);
  }

  /** The two workers share the tracks: all the stems of one are in the same. */
  home(id) { if (!this.homes.has(id)) this.homes.set(id, this.homes.size % this.workers.length); return this.workers[this.homes.get(id)]; }
  work(id, what, args, transfer = []) { const n = ++this.seq; this.busy++; this.dispatchEvent(new Event('busy')); return new Promise((ok, no) => { this.waits.set(n, [ok, no]); this.home(id).postMessage({ id: n, do: what, ...args }, transfer); }).finally(() => { this.busy--; this.dispatchEvent(new Event('busy')); }); }

  /** A stem decoded and handed to its worker: {peaks, frames}. */
  source(id, part) {
    const key = src(id, part); let s = this.sources.get(key); if (s) { s.used = performance.now(); return s.ready; }
    s = { used: performance.now(), bytes: 0, peaks: null }; this.sources.set(key, s);
    s.ready = (async () => {
      this.busy++; this.dispatchEvent(new Event('busy'));
      try {
        const [file, d] = await Promise.all([this.read(id, part === 'full' ? null : part), this.info(id)]); const b = await this.decoder.decodeAudioData(file);
        const l = new Float32Array(b.length); b.copyFromChannel(l, 0); const r = b.numberOfChannels > 1 ? new Float32Array(b.length) : null; if (r) b.copyFromChannel(r, 1);
        const m = part === 'full' ? null : d?.stems; const k = m?.rate ? RATE / m.rate : 1; const frames = m?.frames ? Math.round(m.frames * k) : Infinity; const late = Math.round((m?.mp3Delay ?? 0) * k); const skip = late && b.length - frames >= late * 0.9 ? late : 0;
        const done = await this.work(id, 'take', { key, l, r, skip, frames }, r ? [l.buffer, r.buffer] : [l.buffer]); Object.assign(s, done); this.drawn.set(key, done.peaks); this.dispatchEvent(new CustomEvent('peaks', { detail: key })); return s;
      } catch (err) { this.sources.delete(key); throw err; } finally { this.busy--; this.dispatchEvent(new Event('busy')); }
    })();
    return s.ready;
  }
  peaks(id, part) { return this.drawn.get(src(id, part)) ?? null; }

  info(id) { this.infos ??= new Map(); let d = this.infos.get(id); if (!d) this.infos.set(id, d = this.details(id).catch(() => null)); return d; }
  /** The collection was read again: files may be back. */
  forget() { this.infos?.clear(); this.lost.clear(); }

  /** Listens to a track of the collection: what addTrack needs. asFull: the whole track, as if it had no stems. */
  async listen(id, { asFull = false } = {}) {
    const d = await this.info(id); if (!d?.track) throw new Error('This track is not in the collection any more');
    const full = asFull || !d.stems?.playable; const parts = full ? ['full'] : ['drums', 'bass', 'other', 'vocals'];
    if (full && !d.track.online) throw new Error('The file of this track is not there');
    await Promise.all(parts.map((p) => this.source(id, p)));
    return this.work(id, 'hear', { track: d.track, analysis: d.analysis, vocals: full ? null : d.stems.vocals, keys: Object.fromEntries(parts.map((p) => [p, src(id, p)])) });
  }

  // ---- stems at the tempo and in the key of the mashup

  keyOf(c, p) { const t = p.tracks.find((x) => x.ref === c.track); return `${src(t.id, c.part)}|${t.grid.firstBeat.toFixed(5)}|${t.grid.bpm}|${t.grid.beats?.length ?? 0}|${p.bpm}|${c.pitch}`; }
  /** The sound of a clip if it is ready (null: not yet; it is being made). */
  sound(c, p) {
    const key = this.keyOf(c, p); const m = this.made.get(key); if (m?.pcm) { m.used = performance.now(); return m; }
    if (!m && !this.lost.has(key.split('|').slice(0, 2).join('|'))) this.make(key, c, p).catch(() => {}); return null;
  }
  make(key, c, p) {
    const old = this.made.get(key); if (old) return old.ready; const t = p.tracks.find((x) => x.ref === c.track); const m = { used: performance.now(), pcm: null, error: null }; this.made.set(key, m);
    m.ready = (async () => {
      try {
        const drums = c.part === 'bass' && partsOf(t).includes('drums') && Math.abs(p.bpm / t.grid.bpm - 1) > 1e-6 && !c.pitch ? this.source(t.id, 'drums') : null; await Promise.all([this.source(t.id, c.part), drums]);
        const r = await this.work(t.id, 'make', { key: src(t.id, c.part), drums: src(t.id, 'drums'), grid: t.grid, bpm: p.bpm, pitch: c.pitch, part: c.part }); Object.assign(m, r, { bytes: r.own ? 0 : r.pcm.byteLength }); this.dispatchEvent(new CustomEvent('ready', { detail: key })); return m;
      } catch (err) { m.error = err; this.made.delete(key); this.lost.set(src(t.id, c.part), err); this.dispatchEvent(new CustomEvent('failed', { detail: { track: t, part: c.part, error: err } })); throw err; }
    })();
    return m.ready;
  }
  needs(p) { const l = new Map(); for (const c of p.clips) if (!c.mute) l.set(this.keyOf(c, p), c); return l; }
  /** All that the project needs to be heard: how many are not there yet (they are asked for; one that cannot be made does not count). */
  missing(p) { let n = 0; for (const [key, c] of this.needs(p)) { if (this.lost.has(key.split('|').slice(0, 2).join('|'))) continue; if (!this.sound(c, p)) n++; } return n; }
  /** Waits for all of it. onPart(done, all). */
  async ready(p, onPart = () => {}) { const l = [...this.needs(p)]; let n = 0; onPart(0, l.length); await Promise.all(l.map(([key, c]) => this.make(key, c, p).then(() => onPart(++n, l.length)))); this.tidy(p); }

  /** Lets go of the sounds that have not been used for the longest time, once they take too much room. */
  tidy(p) {
    const need = this.needs(p); const keep = new Set([...need.values()].map((c) => src(p.tracks.find((t) => t.ref === c.track).id, c.part))); let room = 0;
    const l = [...[...this.made].filter(([k, m]) => m.pcm && !need.has(k)).map(([k, m]) => ({ k, m, from: this.made })), ...[...this.sources].filter(([k, s]) => s.peaks && !keep.has(k)).map(([k, m]) => ({ k, m, from: this.sources }))].sort((a, b) => b.m.used - a.m.used);
    for (const x of l) { room += x.m.bytes ?? 0; if (room > ROOM) { x.from.delete(x.k); if (x.from === this.sources) { const id = x.k.split('|')[0]; this.work(id, 'drop', { keys: [x.k] }).catch(() => {}); } } }
  }
}
