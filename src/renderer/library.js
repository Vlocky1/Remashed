// The collection of Reboxed as the page sees it: tracks, playlists, who has stems and who sings, and how
// well each track goes with the mashup.
import { mashupFit, longestVocal, suggestMashups } from '../shared/remash.js';

/** A tempo within reach of another, also at half or double time. */
export const bpmFits = (bpm, to, range = 0.06) => bpm > 0 && to > 0 && [1, 2, 0.5].some((k) => Math.abs((bpm * k) / to - 1) <= range);
const flat = (nodes) => nodes.flatMap((n) => [n, ...(n.children ? flat(n.children) : [])]);
const plain = (s) => String(s ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

export class Library extends EventTarget {
  constructor() {
    super(); this.tracks = []; this.playlists = []; this.byId = new Map(); this.has = {}; this.info = {}; this.found = false; this.reading = false; this.fits = new Map(); this.fitFor = '';
    window.rm.lib.onStems((part) => { if (!part) { this.reading = false; } else Object.assign(this.info, part); this.fits.clear(); this.dispatchEvent(new Event('stems')); });
  }
  async load() {
    this.stamp = await window.rm.lib.stamp(); const r = await window.rm.lib.load(); this.found = r.found; this.databaseDir = r.databaseDir; this.stemsRoot = r.stemsRoot; this.stemsRootOk = r.stemsRootOk; this.has = r.stems; this.tracks = r.tracks; this.playlists = r.playlists; this.lists = new Map(flat(r.playlists).map((n) => [n.id, n]));
    this.byId = new Map(r.tracks.map((t) => [t.id, t])); for (const t of r.tracks) t.words = plain(`${t.title} ${t.artist} ${t.genre ?? ''}`); this.fits.clear();
    const ids = Object.keys(r.stems); if (ids.length) { this.reading = true; window.rm.lib.stems(ids); } this.dispatchEvent(new Event('load')); return r.found;
  }
  /** Reads the collection again if Reboxed changed it meanwhile (new stems, new tracks). */
  async refresh() { if (this.busy) return false; this.busy = true; try { if (await window.rm.lib.stamp() === this.stamp) return false; await this.load(); return true; } finally { this.busy = false; } }
  get(id) { return this.byId.get(id) ?? null; }
  /** Where someone sings in a track with stems that are not faulty (null: unknown, or none). */
  vocals(id) { const i = this.info[id]; return i && !i.fault ? i.vocals : null; }
  sung(t) { const v = this.vocals(t.id); return v ? longestVocal(v, t.bpm)?.bars ?? 0 : null; }

  search(text, list = this.tracks) { const words = plain(text).split(/\s+/).filter(Boolean); return words.length ? list.filter((t) => words.every((w) => t.words.includes(w))) : list; }

  /** How the voice of a track goes over the mashup: what mashupFit says, or null when there is nothing to compare with. */
  fit(t, p) {
    if (!p.tracks.length) return null; const base = this.get(p.tracks[0].id); const key = `${p.tracks[0].id}|${p.key}|${p.bpm}`; if (this.fitFor !== key) { this.fits.clear(); this.fitFor = key; }
    let f = this.fits.get(t.id); if (f === undefined) { const has = this.has[t.id]; const v = has ? this.info[t.id] : null; f = has && !v ? null : v?.fault ? { ok: false, score: 0, why: 'fault' } : mashupFit({ ...base, genre: p.tracks[0].genre, key: p.key, bpm: p.bpm }, t, null, v?.vocals ?? null); this.fits.set(t.id, f); } return f;
  }

  usable(t) { return !!(this.has[t.id] && this.info[t.id] && !this.info[t.id].fault && t.key && t.bpm); }
  /** The best voices over a track: [{track, score, …}]. */
  voicesFor(base, n = 8, p = null) { const a = { ...base, ...(p ? { key: p.key, bpm: p.bpm } : {}) }; const used = new Set(p?.tracks.map((t) => t.id)); return suggestMashups(a, null, this.tracks.filter((t) => this.usable(t) && !used.has(t.id)).map((t) => ({ track: t, vocals: this.info[t.id].vocals })), n); }
  /**
   * Two tracks that make a good mashup: {base, voice}, among `list` first, then in the whole collection. Never
   * the same pair twice in a row: `seen` holds those already given.
   */
  pair(list, seen) {
    for (const from of [list, this.tracks]) {
      const can = from.filter((t) => this.usable(t)); const some = [...can].sort(() => Math.random() - 0.5).slice(0, 40); let best = null;
      for (const base of some) for (const v of this.voicesFor(base, 3)) { if (seen.has(`${base.id}|${v.track.id}`)) continue; const s = v.score + (from.includes(v.track) ? 12 : 0) + Math.random() * 6; if (!best || s > best.s) best = { base, voice: v.track, s }; }
      if (best) return best;
    }
    return null;
  }
}
