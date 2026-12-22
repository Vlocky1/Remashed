// The projects (.rmshd) on disk: saved in one go, opened and checked before the page sees them, the recent
// ones, and the one that was being worked on when Remashed stopped by surprise. The page never gives a
// path of its own: only one that was chosen in a window, given by Windows, or used before.
import { mkdir, readFile, rm, stat } from 'node:fs/promises';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { checkProject } from '../shared/project.js';
import { fileName, freeName, there, writeSafe } from './files.js';

export const EXT = '.rmshd'; const MAX = 16 * 1024 * 1024; const RECENT = 14;
const key = (f) => resolve(f).toLowerCase();

export class Projects {
  /** @param {{dir: () => string, appDir: string}} o dir: the usual folder of the projects (it follows Reboxed's database) */
  constructor({ dir, appDir }) { this.dir = dir; this.list = join(appDir, 'recent.json'); this.crash = join(appDir, 'recovery.json'); this.known = new Set(); }

  /** From now on the page may open and save this file. */
  allow(file) { const f = resolve(String(file)); if (extname(f).toLowerCase() !== EXT) throw new Error(`Not a ${EXT} file`); this.known.add(key(f)); return f; }
  check(file) { const f = resolve(String(file ?? '')); if (!this.known.has(key(f)) || extname(f).toLowerCase() !== EXT) throw new Error('This file was not chosen here'); return f; }

  async recents() {
    const l = JSON.parse(await readFile(this.list, 'utf8').catch(() => '[]')); const out = [];
    for (const r of Array.isArray(l) ? l : []) if (typeof r?.file === 'string' && extname(r.file).toLowerCase() === EXT) { this.known.add(key(r.file)); out.push({ file: r.file, name: String(r.name ?? basename(r.file, EXT)), at: Number(r.at) || 0, there: await there(r.file) }); }
    return out;
  }
  async used(file, name) {
    const l = (await this.recents()).filter((r) => key(r.file) !== key(file)).map(({ there: _t, ...r }) => r);
    await writeSafe(this.list, JSON.stringify([{ file, name, at: Date.now() }, ...l].slice(0, RECENT))).catch(() => {});
  }
  async forget(file) { const l = (await this.recents()).filter((r) => key(r.file) !== key(file)).map(({ there: _t, ...r }) => r); await writeSafe(this.list, JSON.stringify(l)); }

  /** {file, project, left}: left = how many things in it made no sense and were left out. */
  async open(file) {
    const f = this.check(file); if ((await stat(f)).size > MAX) throw new Error('This file is too large to be a project');
    let data; try { data = JSON.parse(await readFile(f, 'utf8')); } catch { throw new Error('This file cannot be read: it is damaged, or not a Remashed project'); }
    const r = checkProject(data); await this.used(f, r.project.name); return { file: f, ...r };
  }

  /** Writes a project. No file yet: in the usual folder, under its name. Returns its path. */
  async save(project, file = null) {
    const { project: p } = checkProject(project); p.updated = Date.now(); if (!p.created) p.created = p.updated; let f = file ? this.check(file) : null;
    if (!f) {
      const dir = this.dir(); await mkdir(dir, { recursive: true });
      f = await freeName(dir, fileName(p.name), EXT, async (x) => { try { return JSON.parse(await readFile(x, 'utf8')).id === p.id; } catch { return false; } });
    }
    await mkdir(dirname(f), { recursive: true }); await writeSafe(f, `${JSON.stringify(p, null, 1)}\n`); this.known.add(key(f)); await this.used(f, p.name); return { file: f, updated: p.updated };
  }

  /** Kept aside while the work is not saved: found again after a crash. null: nothing to keep. */
  async keep(state) {
    if (!state) return rm(this.crash, { force: true });
    return writeSafe(this.crash, JSON.stringify({ at: Date.now(), file: state.file ?? null, project: checkProject(state.project).project }));
  }
  async kept() {
    try { const r = JSON.parse(await readFile(this.crash, 'utf8')); const { project } = checkProject(r.project); let file = null; if (typeof r.file === 'string' && await there(r.file)) file = this.allow(r.file); return { at: Number(r.at) || 0, file, project }; } catch { return null; }
  }
}
