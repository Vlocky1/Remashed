// Files that are never left half written, and names Windows accepts.
import { rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

let seq = 0;
/** Written beside, then put in place in one go: a power cut leaves the old file or the new one, never a piece. */
export async function writeSafe(file, data) {
  const tmp = `${file}.${process.pid}-${++seq}.tmp`;
  try {
    await writeFile(tmp, data, { flush: true });
    for (let i = 0; ; i++) { try { await rename(tmp, file); return file; } catch (err) { if (i >= 5 || !['EPERM', 'EBUSY', 'EACCES'].includes(err.code)) throw err; await new Promise((r) => setTimeout(r, 60 * (i + 1))); } } // an antivirus holds new files for a moment
  } catch (err) { await rm(tmp, { force: true }).catch(() => {}); throw err; }
}

/** A name for a file, readable and accepted everywhere. */
export function fileName(name, fallback = 'Mashup') {
  const s = String(name ?? '').replace(/[\u0000-\u001f<>:"/\\|?*]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120).replace(/[. ]+$/, '');
  return !s || /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(s) ? fallback : s;
}
export const there = (f) => stat(f).then(() => true, () => false);
/** The first name that is free: "Name.ext", "Name (2).ext"… mine(file) → true when the file there may be replaced. */
export async function freeName(dir, name, ext, mine = async () => false) {
  for (let i = 1; i < 1000; i++) { const f = join(dir, `${name}${i > 1 ? ` (${i})` : ''}${ext}`); if (!await there(f) || await mine(f)) return f; }
  throw new Error('No free name for the file');
}
