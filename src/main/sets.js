// Remashed sets: one JSON file per set in <Reboxed database>/remashed/. Reboxed reads them (its
// REMASHED extension) and keeps each one as a playlist whose transitions the Automix plays.
import { mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const okId = (id) => typeof id === 'string' && /^[\w-]{1,64}$/.test(id);

export class SetStore {
  constructor(dir) { this.dir = dir; }

  async list() {
    const files = (await readdir(this.dir).catch(() => [])).filter((f) => f.endsWith('.json'));
    const out = [];
    for (const f of files) {
      try { const s = JSON.parse(await readFile(join(this.dir, f), 'utf8')); if (s?.app === 'Remashed' && okId(s.id)) out.push(s); } catch { /* skipped */ }
    }
    return out.sort((a, b) => (b.updated ?? 0) - (a.updated ?? 0));
  }

  async save(set) {
    if (!okId(set?.id)) throw new Error('Bad set id');
    const clean = {
      app: 'Remashed', v: 1, id: set.id, name: String(set.name || 'Set').slice(0, 120),
      created: Number(set.created) || Date.now(), updated: Date.now(),
      trackIds: (set.trackIds ?? []).filter((x) => typeof x === 'string').slice(0, 2000),
      transitions: set.transitions && typeof set.transitions === 'object' ? set.transitions : {},
    };
    await mkdir(this.dir, { recursive: true });
    const file = join(this.dir, `${clean.id}.json`);
    await writeFile(`${file}.tmp`, JSON.stringify(clean, null, 1));
    await rename(`${file}.tmp`, file);
    return clean;
  }

  async remove(id) {
    if (!okId(id)) return false;
    await unlink(join(this.dir, `${id}.json`)).catch(() => {});
    return true;
  }
}
