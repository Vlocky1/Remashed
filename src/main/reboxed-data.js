// Reboxed's collection, read only: where Reboxed keeps it (location.json in its app folder), the
// tracks and playlists (library.json), each track's analysis (phrases) and its stems (the folders
// Reboxed made: <stems root>/<track>/{drums,bass,other,vocals}.mp3 + reboxed-stems.json).
// Remashed never writes there, except its own projects and mashups in <database>/remashed/.
import { open, readdir, readFile, stat } from 'node:fs/promises';
import { basename, dirname, extname, join, resolve, sep } from 'node:path';
import { rebasePaths } from '../shared/portable-paths.js';
import { id3Size, mp3Lead, onTheirClock } from '../shared/mp3-lead.js';

export const STEMS = ['drums', 'bass', 'other', 'vocals'];
const META_FILES = ['reboxed-stems.json', 'rbclone-stems.json', 'meta.json'];
const safe = (id) => String(id).replace(/[^\w-]/g, '_');
const trackName = (p) => basename(p, extname(p));
const TRACK_FIELDS = ['id', 'title', 'artist', 'genre', 'bpm', 'key', 'duration', 'beatgrid', 'features', 'path', 'source', 'rbLead', 'artwork', 'rating', 'missing', 'stems', 'dateAdded'];

export class ReboxedData {
  /** @param {string} appDir Reboxed's app folder (%APPDATA%/Reboxed) */
  constructor(appDir) {
    this.appDir = appDir;
    this.loc = null; this.lib = null; this.byId = new Map(); this.metaCache = new Map();
  }

  get databaseDir() { return this.loc?.database || this.appDir; }
  get stemsRoot() {
    if (this.loc?.stemsMode === 'beside') return null;
    if (this.loc?.stemsMode === 'custom' && this.loc?.stemsDir) return this.loc.stemsDir;
    return join(this.databaseDir, 'stems');
  }
  /** Remashed's own folder there: projects/ and mashups/. */
  get ownDir() { return join(this.databaseDir, 'remashed'); }

  /** Read (again) the collection. Returns {found, tracks, playlists, databaseDir}. */
  async load() {
    this.loc = JSON.parse(await readFile(join(this.appDir, 'location.json'), 'utf8').catch(() => '{}'));
    // only where the library is: never the accounts kept in the same file
    this.loc = { database: this.loc.database ?? null, stemsMode: this.loc.stemsMode ?? 'database', stemsDir: this.loc.stemsDir ?? null };
    let data;
    try { data = JSON.parse(await readFile(join(this.databaseDir, 'library.json'), 'utf8')); } catch { this.lib = null; this.byId.clear(); return { found: false, tracks: [], playlists: [], databaseDir: this.databaseDir }; }
    data = rebasePaths(data, data.dbDir ?? null, this.databaseDir);
    if (!Array.isArray(data?.tracks)) data = { ...data, tracks: [] };
    const tracks = data.tracks.map((t) => Object.fromEntries(TRACK_FIELDS.filter((k) => t[k] !== undefined).map((k) => [k, t[k]])));
    // which files are there now (a removable drive may be unplugged)
    await Promise.all(tracks.map(async (t) => { t.online = !!t.path && await stat(t.path).then((x) => x.isFile(), () => false); }));
    this.lib = { tracks, playlists: tidyNodes(data.playlists ?? []) };
    this.byId = new Map(tracks.map((t) => [t.id, t]));
    this.metaCache.clear();
    return { found: true, tracks, playlists: this.lib.playlists, databaseDir: this.databaseDir };
  }

  track(id) { return this.byId.get(id) ?? null; }

  /** Changes when Reboxed changed its collection or made stems: the page then reads it again. */
  async stamp() { const at = (f) => stat(f).then((x) => Math.round(x.mtimeMs), () => 0); return (await Promise.all([at(join(this.appDir, 'location.json')), at(join(this.databaseDir, 'library.json')), at(this.stemsRoot ?? this.databaseDir)])).join('|'); }

  /** Is the stems folder there (a removable drive may be unplugged)? */
  async stemsRootOk() {
    const root = this.stemsRoot;
    return !root || stat(root).then((x) => x.isDirectory(), () => false);
  }

  /** Which tracks have stems, quickly (folder names only, no file read): id -> true. */
  async stemsIndex() {
    const names = new Set();
    for (const root of [...new Set([this.stemsRoot, join(this.databaseDir, 'stems')].filter(Boolean))]) {
      for (const n of await readdir(root).catch(() => [])) names.add(n.toLowerCase());
    }
    const out = {};
    for (const t of this.lib?.tracks ?? []) {
      if (!t.path) continue;
      const n = trackName(t.path).toLowerCase();
      if (names.has(n) || names.has(`${n} [${safe(t.id).slice(0, 8)}]`.toLowerCase()) || (this.loc?.stemsMode === 'beside' && t.stems)) out[t.id] = true;
    }
    return out;
  }

  /** What Reboxed found in a track: {waveform: {pps, low, mid, high (base64)}, phrases, beatgrid} (null when it has not analysed it). */
  async wave(id) {
    try {
      const a = JSON.parse(await readFile(join(this.databaseDir, 'analysis', `${safe(id)}.json`), 'utf8'));
      return { beatgrid: a.beatgrid ?? null, phrases: a.phrases ?? null, waveform: a.waveform?.low ? { pps: a.waveform.pps, low: a.waveform.low, mid: a.waveform.mid, high: a.waveform.high } : null };
    } catch { return null; }
  }

  /** Seconds by which an imported grid is late (see mp3-lead.js); 0 when it was put right already, or is Reboxed's own. */
  async lead(id) {
    const t = this.track(id); if (!t?.path || !onTheirClock(t) || !/\.mp3$/i.test(t.path)) return 0; let f = null;
    try { f = await open(t.path, 'r'); const h = Buffer.alloc(10); await f.read(h, 0, 10, 0); const b = Buffer.alloc(4096); const { bytesRead } = await f.read(b, 0, 4096, id3Size(h)); return mp3Lead(b.subarray(0, bytesRead)); } catch { return null; } finally { await f?.close(); }
  }

  /** Where Reboxed may have put this track's stems, in its own search order. */
  stemDirs(id, path) {
    const dirs = [];
    if (path) {
      const name = trackName(path);
      const root = this.stemsRoot;
      if (root) dirs.push(join(root, name), join(root, `${name} [${safe(id).slice(0, 8)}]`));
      dirs.push(join(dirname(path), 'stems', name));
      dirs.push(join(this.databaseDir, 'stems', name), join(this.databaseDir, 'stems', `${name} [${safe(id).slice(0, 8)}]`));
    }
    dirs.push(join(this.appDir, 'stems', safe(id), 'hq'), join(this.appDir, 'stems', safe(id), 'fast'));
    return [...new Set(dirs)];
  }

  /**
   * The stems of a track: {dir, format, v, rate, frames, quality, vocals: [[start, end] s], env, files} or
   * null. files: stem -> file, only for playable formats (mp3 / wav).
   */
  async stems(id) {
    if (this.metaCache.has(id)) return this.metaCache.get(id);
    const t = this.track(id);
    let found = null;
    for (const dir of t ? this.stemDirs(id, t.path) : []) {
      let m = null;
      for (const f of META_FILES) { try { m = JSON.parse(await readFile(join(dir, f), 'utf8')); break; } catch { /* next */ } }
      if (!m) continue;
      if (m.track && t.path && basename(m.track).toLowerCase() !== basename(t.path).toLowerCase()) continue; // another track, same name
      const format = m.format ?? 'pcm';
      const files = {};
      if (format === 'mp3' || format === 'wav') {
        for (const s of STEMS) { const f = join(dir, `${s}.${format}`); if (await stat(f).then((x) => x.isFile(), () => false)) files[s] = f; }
      }
      found = { dir, format, v: m.v ?? 1, rate: m.rate ?? 44100, frames: m.frames ?? 0, quality: m.quality ?? null, mp3Delay: m.mp3Delay ?? 0, vocals: Array.isArray(m.vocals) ? m.vocals : null, env: m.env ?? null, files, playable: Object.keys(files).length === 4 };
      break;
    }
    this.metaCache.set(id, found);
    return found;
  }

  /** A track's cover, only from Reboxed's own artwork folders (null when there is none). */
  async artwork(id) {
    const p = this.track(id)?.artwork;
    if (!p || !/\.(jpe?g|png|webp)$/i.test(p)) return null;
    const dirs = [join(this.databaseDir, 'artwork'), join(this.appDir, 'artwork')].map((d) => d.toLowerCase() + sep);
    const full = resolve(p);
    if (!dirs.some((d) => full.toLowerCase().startsWith(d))) return null;
    return readFile(full);
  }

  /** Bytes of an audio file the page may play: the track itself or one of its stems. */
  async audio(id, stem = null) {
    const t = this.track(id);
    if (!t) throw new Error('Track not in the Reboxed collection');
    if (!stem) return readFile(t.path);
    if (!STEMS.includes(stem)) throw new Error('Unknown stem');
    const m = await this.stems(id);
    if (!m?.files?.[stem]) throw new Error('No stems for this track (make them in Reboxed)');
    return readFile(m.files[stem]);
  }
}

/** Folders and playlists only (smart lists and their rules are Reboxed's business). */
function tidyNodes(nodes) {
  const out = [];
  for (const n of nodes) {
    if (n.type === 'folder') out.push({ id: n.id, type: 'folder', name: n.name, src: n.src ?? null, children: tidyNodes(n.children ?? []) });
    else if (n.type === 'playlist') out.push({ id: n.id, type: 'playlist', name: n.name, trackIds: n.trackIds ?? [] });
  }
  return out;
}
