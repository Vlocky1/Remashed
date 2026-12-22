// What the stems of the whole collection say, without their sound: where someone sings, whether they are
// faulty. Read once from each stems folder, in the background and a little at a time, then kept in one
// small file: the list can tell which tracks go with the mashup without opening a thousand files.
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { stemsFault } from '../shared/stem-check.js';
import { writeSafe } from './files.js';

const r1 = (x) => Math.round(x * 10) / 10;
export class StemsInfo {
  constructor(data, file) { this.data = data; this.file = file; this.map = null; this.running = null; }
  async load() { if (!this.map) { const j = JSON.parse(await readFile(this.file, 'utf8').catch(() => '{}')); this.map = j.v === 1 && j.map && typeof j.map === 'object' ? j.map : {}; } return this.map; }

  /** One track: {vocals: [[start, end] s], quality, fault} or null. */
  async read(id) {
    const s = await this.data.stems(id); if (!s?.playable) return null; const at = await stat(join(s.dir, 'reboxed-stems.json')).then((x) => Math.round(x.mtimeMs), () => 0);
    const old = this.map?.[id]; if (old && old.at === at && old.dir === s.dir) return old; const wave = s.v >= 2 ? null : (await this.data.wave(id))?.waveform ?? null;
    const r = { at, dir: s.dir, quality: s.quality, vocals: (s.vocals ?? []).slice(0, 200).map(([a, b]) => [r1(a), r1(b)]), fault: s.v >= 2 ? null : stemsFault(s, wave) }; this.map[id] = r; return r;
  }

  /** Reads what is not known yet among these tracks. onPart: every 40 tracks or so, what was found. */
  async all(ids, onPart) {
    if (this.running) return this.running; await this.load();
    this.running = (async () => {
      let part = {}; let n = 0; let fresh = false; const sent = async () => { if (Object.keys(part).length) onPart(part); part = {}; };
      for (const id of ids) {
        const before = this.map[id]; const r = await this.read(id).catch(() => null); if (r) { part[id] = { vocals: r.vocals, quality: r.quality, fault: r.fault }; if (r !== before) { fresh = true; await new Promise((ok) => setTimeout(ok, 2)); } }
        if (++n % 60 === 0) { await sent(); await new Promise((ok) => setImmediate(ok)); }
      }
      await sent(); const gone = Object.keys(this.map).filter((id) => !this.data.track(id)); for (const id of gone) { delete this.map[id]; fresh = true; }
      if (fresh) await writeSafe(this.file, JSON.stringify({ v: 1, map: this.map })).catch(() => {});
    })().finally(() => { this.running = null; });
    return this.running;
  }
}
