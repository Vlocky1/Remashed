// What the user chose, kept on this computer. By default the look is the one of Reboxed ("Comme Reboxed"):
// theme, accent, size, top bar and animations are read from it, and read again when the window comes back.
const KEY = 'remashed.settings';
export const LOOK = ['theme', 'themeAccent', 'uiScale', 'topbarLabels', 'animations'];
const FIRST = { follow: true, theme: 'dark', themeAccent: null, uiScale: 1, topbarLabels: 'full', animations: null, intro: true, volume: 0.9, snap: 4, lanes: 'M', kbps: 320, browser: 270, inspector: 268, updates: true };

export class Settings {
  constructor() { let kept = {}; try { kept = JSON.parse(localStorage.getItem(KEY)) ?? {}; } catch { /* first time */ } Object.assign(this, FIRST, Object.fromEntries(Object.entries(kept).filter(([k]) => k in FIRST))); this.reboxed = {}; }
  save() { try { localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(Object.keys(FIRST).map((k) => [k, this[k]])))); } catch { /* not allowed: only for this time */ } }
  /** The look to show now. */
  get look() { const own = Object.fromEntries(LOOK.map((k) => [k, this[k]])); if (!this.follow) return own; const r = this.reboxed; return Object.fromEntries(LOOK.map((k) => [k, r[k] ?? FIRST[k]])); }
  /** Reads Reboxed's look again: true when it changed something. */
  async refresh() { if (!this.follow) return false; const r = await window.rm.look().catch(() => null); if (!r) return false; const before = JSON.stringify(this.look); this.reboxed = r; return JSON.stringify(this.look) !== before; }
  /** A choice of the user in Appearance: from then on the look is theirs, starting from the one they see. */
  own(key, value) { if (this.follow) { Object.assign(this, this.look); this.follow = false; } this[key] = value; this.save(); }
}
