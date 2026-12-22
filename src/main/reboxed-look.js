// The appearance chosen in Reboxed (theme, accent, size, animations), so its sister apps can look the
// same. Read only: from Reboxed's folder, only where its library is; from the library, only
// these settings.
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

const HEX = /^#[0-9a-f]{6}$/i;
const oneOf = (v, list) => (list.includes(v) ? v : undefined);

/** Only what the appearance needs, checked. @param {object} s Reboxed's settings */
export function lookOf(s) {
  const size = Number(s?.uiScale);
  return {
    theme: typeof s?.theme === 'string' && /^[a-z]{1,20}$/.test(s.theme) ? s.theme : 'dark',
    themeAccent: HEX.test(s?.themeAccent ?? '') ? s.themeAccent : null,
    uiScale: size >= 0.7 && size <= 1.5 ? size : 1,
    topbarLabels: oneOf(s?.topbarLabels, ['full', 'icons']) ?? 'full',
    animations: oneOf(s?.animations, ['full', 'light', 'off']) ?? null, // null: as Windows asks
  };
}

export class ReboxedLook {
  /** @param {string} appDir Reboxed's own folder (%APPDATA%/Reboxed) */
  constructor(appDir) { this.appDir = appDir; this.at = null; this.look = null; }

  /** The appearance of Reboxed now, or null when Reboxed was never used here. Cheap when nothing changed. */
  async read() {
    let dir = this.appDir;
    try { dir = JSON.parse(await readFile(join(this.appDir, 'location.json'), 'utf8')).database || dir; } catch { /* its default place */ }
    try {
      const file = join(dir, 'library.json'); const { mtimeMs } = await stat(file);
      if (this.at !== mtimeMs) { this.look = lookOf(JSON.parse(await readFile(file, 'utf8')).settings); this.at = mtimeMs; }
      return this.look;
    } catch { return null; }
  }
}
