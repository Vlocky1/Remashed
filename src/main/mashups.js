// Finished mashups: an MP3 in <database>/remashed/mashups/ and, beside it, what Reboxed needs to bring it
// into the collection (exact beat grid, key, cues, its project). The sound comes from the page in pieces,
// is encoded here, goes back to the page to be decoded and measured, and only then gets its place.
import { copyFile, mkdir, readdir, readFile, rm, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { mp3Stream } from '../shared/mp3.js';
import { fileName, freeName, there, writeSafe } from './files.js';

const u32 = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
/** ID3v2.3 tag: title, artist, genre, tempo, key, cover (JPEG). */
export function id3({ title = '', artist = '', genre = '', bpm = 0, key = '', comment = '', cover = null } = {}) {
  const frame = (id, body) => Buffer.concat([Buffer.from(id, 'latin1'), Buffer.from(u32(body.length)), Buffer.from([0, 0]), body]); const utf16 = (s) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(String(s), 'utf16le')]);
  const text = (id, s) => (s ? [frame(id, Buffer.concat([Buffer.from([1]), utf16(s)]))] : []);
  const frames = [...text('TIT2', title), ...text('TPE1', artist), ...text('TCON', genre), ...text('TBPM', bpm ? String(Math.round(bpm)) : ''), ...text('TKEY', key),
    ...(comment ? [frame('COMM', Buffer.concat([Buffer.from([1]), Buffer.from('eng', 'latin1'), utf16(''), Buffer.from([0, 0]), utf16(comment)]))] : []),
    ...(cover?.length ? [frame('APIC', Buffer.concat([Buffer.from([0]), Buffer.from('image/jpeg\0', 'latin1'), Buffer.from([3, 0]), Buffer.from(cover)]))] : [])];
  const body = Buffer.concat(frames); const n = body.length; return Buffer.concat([Buffer.from('ID3', 'latin1'), Buffer.from([3, 0, 0, (n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127]), body]);
}

const RATES = [320, 256, 192];
export class Mashups {
  /** @param {{dir: () => string, database: () => string}} o */
  constructor({ dir, database }) { this.dir = dir; this.database = database; this.jobs = new Map(); this.seq = 0; }

  /** A new export: the sound follows in order (add), then end gives the bytes of the MP3 to measure. */
  async begin({ rate = 44100, kbps = 320, tags = {} } = {}) {
    if (rate !== 44100 && rate !== 48000) throw new Error('Unknown sample rate'); this.jobs.clear(); // one at a time: an export given up leaves nothing
    const id = ++this.seq; this.jobs.set(id, { enc: await mp3Stream(rate, RATES.includes(kbps) ? kbps : 320), tags, frames: 0, bytes: null }); return id;
  }
  job(id) { const j = this.jobs.get(id); if (!j) throw new Error('This export was stopped'); return j; }
  add(id, pcm) { const j = this.job(id); const b = pcm instanceof Int16Array ? pcm : new Int16Array(pcm); j.enc.add(b, 0, b.length >> 1); j.frames += b.length >> 1; return j.frames; }
  end(id) {
    const j = this.job(id); const { cover, ...t } = j.tags; const s = (v, n) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').slice(0, n);
    const tag = id3({ title: s(t.title, 200), artist: s(t.artist, 200), genre: s(t.genre, 80), key: s(t.key, 8), comment: s(t.comment, 300), bpm: Number(t.bpm) || 0, cover: cover && cover.byteLength < 4e6 ? Buffer.from(cover) : null });
    j.bytes = Buffer.concat([tag, j.enc.end()]); j.enc = null; return j.bytes;
  }
  cancel(id) { this.jobs.delete(id); }

  /** Is Reboxed's database there (it can be on a drive that is not plugged in)? */
  async ready() { return stat(this.database()).then((x) => x.isDirectory(), () => false); }

  /**
   * Puts the finished MP3 in its place, then its description (Reboxed reads it from there). The same
   * mashup exported again takes the place of the former one. info: {id, title, artist, genre, key, grid,
   * cues, project}. Returns {file, json, renamed}: renamed = the old file was in use, a new name was taken.
   */
  async commit(id, info) {
    const j = this.job(id); if (!j.bytes) throw new Error('The sound is not finished'); if (!/^[\w-]{1,64}$/.test(info?.id ?? '')) throw new Error('A mashup needs an id');
    if (!await this.ready()) throw new Error(`The database folder of Reboxed is not there (${this.database()}): plug its drive in, or save the MP3 elsewhere`);
    const dir = this.dir(); await mkdir(dir, { recursive: true }); const json = join(dir, `${info.id}.json`);
    const old = await readFile(json, 'utf8').then((t) => JSON.parse(t).file, () => null); const former = typeof old === 'string' && old === basename(old) ? join(dir, old) : null;
    const others = new Set(); for (const f of await readdir(dir)) if (f.endsWith('.json') && f !== `${info.id}.json`) { const o = await readFile(join(dir, f), 'utf8').then((t) => JSON.parse(t).file, () => null); if (o) others.add(String(o).toLowerCase()); }
    const own = async (f) => !!former && f.toLowerCase() === former.toLowerCase() && !others.has(basename(f).toLowerCase());
    const name = fileName(info.artist ? `${info.artist} - ${info.title}` : info.title); let file = await freeName(dir, name, '.mp3', own); let renamed = false;
    try { await writeSafe(file, j.bytes); } catch (err) { // played by Reboxed right now: Windows refuses to replace it
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(err.code) || !await there(file)) throw err; file = await freeName(dir, name, '.mp3'); await writeSafe(file, j.bytes); renamed = true;
    }
    await writeSafe(json, `${JSON.stringify({ app: 'Remashed', kind: 'mashup', v: 1, id: info.id, file: basename(file), updated: Date.now(), title: info.title, artist: info.artist, genre: info.genre, key: info.key, grid: info.grid, cues: info.cues, project: info.project }, null, 1)}\n`);
    if (former && former.toLowerCase() !== file.toLowerCase() && !others.has(basename(former).toLowerCase())) await rm(former, { force: true }).catch(() => {}); // still in use: it stays, nothing points to it
    return { file, json, renamed };
  }
  async saveAs(id, file) { const j = this.job(id); if (!j.bytes) throw new Error('The sound is not finished'); await writeSafe(file, j.bytes); return file; }
  /** The mashups already there: {id: {file, updated}}. */
  async list() { const out = {}; for (const f of (await readdir(this.dir()).catch(() => [])).filter((x) => x.endsWith('.json'))) { try { const m = JSON.parse(await readFile(join(this.dir(), f), 'utf8')); if (m.app === 'Remashed' && m.kind === 'mashup' && typeof m.file === 'string' && await there(join(this.dir(), basename(m.file)))) out[m.id] = { file: join(this.dir(), basename(m.file)), updated: m.updated }; } catch { /* not one of ours */ } } return out; }
  async copy(id, to) { const m = (await this.list())[id]; if (!m) throw new Error('This mashup is not there any more'); await copyFile(m.file, to); return to; }
}
