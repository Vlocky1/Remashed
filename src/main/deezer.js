// Artists that go together, from Deezer's public API (free, no account, no key): the DJ prefers them
// when it chooses what comes next. Only artist names are sent. Answers are kept 30 days on disk.
import { readFile, writeFile } from 'node:fs/promises';

const API = 'https://api.deezer.com';
const KEEP = 30 * 24 * 3600 * 1000;
const plain = (s) => String(s ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

export class Deezer {
  /** @param {string} file cache file @param {typeof fetch} fetch */
  constructor(file, fetch) { this.file = file; this.fetch = fetch; this.cache = null; this.saving = null; }

  async load() {
    if (this.cache) return;
    try { this.cache = JSON.parse(await readFile(this.file, 'utf8')); } catch { this.cache = {}; }
  }

  async get(path) {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 6000);
    try {
      const r = await this.fetch(`${API}${path}`, { signal: ctl.signal });
      if (!r.ok) throw new Error(`Deezer ${r.status}`);
      const j = await r.json();
      if (j.error) throw new Error(j.error.message ?? 'Deezer error');
      return j;
    } finally { clearTimeout(t); }
  }

  /** Names of artists close to `name` ([] when Deezer does not know it). */
  async related(name) {
    const key = plain(name);
    if (!key) return [];
    await this.load();
    const hit = this.cache[key];
    if (hit && Date.now() - hit.at < KEEP) return hit.names;
    const s = await this.get(`/search/artist?q=${encodeURIComponent(String(name).slice(0, 80))}&limit=5`);
    const artist = (s.data ?? []).find((a) => plain(a.name) === key) ?? null;
    const names = artist ? ((await this.get(`/artist/${Number(artist.id)}/related?limit=40`)).data ?? []).map((a) => String(a.name)).slice(0, 40) : [];
    this.cache[key] = { at: Date.now(), names };
    clearTimeout(this.saving);
    this.saving = setTimeout(() => writeFile(this.file, JSON.stringify(this.cache)).catch(() => {}), 2000);
    return names;
  }
}
