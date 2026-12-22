// Reboxed's collection, below the timeline: its playlists, its tracks, and for each one how well it goes
// with the mashup. Only the rows in view exist.
import { tx } from '../../shared/i18n.js';
import { bpmFits } from '../library.js';
import { closeMenu, contextMenu, fmtTime, h, put } from './dom.js';
import { carry } from './drag.js';
import { icon } from './icons.js';
import { keyPill, REF_COLOR } from './names.js';

const ROW = 24;
const COLS = [['hear', '', 26], ['art', '', 28], ['title', tx('Title'), 'minmax(150px, 2.4fr)'], ['artist', tx('Artist'), 'minmax(100px, 1.5fr)'], ['bpm', 'BPM', 58], ['key', tx('Key'), 50], ['time', tx('Time'), 52], ['stems', 'Stems', 62], ['voice', tx('Voice'), 66], ['fit', tx('Goes with it'), 'minmax(92px, .8fr)']];
const WHY = { stems: tx('no stems'), key: tx('key unknown'), voice: tx('hardly sung'), fault: tx('faulty stems') };

/** Why a track goes, or not, with the mashup, in a few words. */
export function fitText(f) {
  if (!f) return ''; const s = (n, u) => `${n > 0 ? '+' : '−'}${Math.abs(n)}${u}`; if (f.ok) return [f.shift ? s(f.shift, ' st') : tx('same key'), f.tempo ? s(f.tempo, ' %') : tx('same tempo')].join(' · '); if (f.why === 'shift') return tx`key ${s(f.shift, '')}`; if (f.why === 'tempo') return f.tempo === null || f.tempo === undefined ? tx('tempo unknown') : tx`tempo ${s(f.tempo, ' %')}`; return WHY[f.why] ?? '';
}

export class Browser {
  constructor({ library, session, timeline, preview, run }) {
    Object.assign(this, { library, session, timeline, preview, run }); this.list = 'all'; this.sort = null; this.rows = []; this.pool = []; this.art = new Map(); this.sel = null; this.openLists = new Set();
    this.tree = h('div.tree'); this.search = h('input.search-input', { type: 'text', placeholder: tx('Title, artist, genre…'), spellcheck: false }); this.search.oninput = () => { this.query = this.search.value; this.fill(true); }; this.search.onkeydown = (e) => { e.stopPropagation(); if (e.key === 'Escape') { if (this.search.value) { this.search.value = ''; this.query = ''; this.fill(true); } else this.search.blur(); } if (e.key === 'ArrowDown' || e.key === 'Enter') { e.preventDefault(); this.search.blur(); this.scroll.focus(); if (!this.sel && this.rows.length) this.choose(0); } };
    this.count = h('span.count'); this.need = h('label.check.only', { title: tx('Only the tracks with stems and a voice that go with the mashup') }, h('input', { type: 'checkbox', onchange: (e) => { this.show(e.target.checked ? 'fits' : 'all'); } }), h('span', {}, tx('Only what goes with it'))); this.note = h('span.status.lib-note'); this.head = h('div.thead'); this.body = h('div.tbody'); this.none = h('div.tnone', { hidden: true }); this.scroll = h('div.tscroll', { tabIndex: 0 }, this.head, this.body, this.none);
    this.el = h('section.browser', {}, h('div.tree-pane', {}, this.tree), h('div.list-pane', {}, h('div.list-tools', {}, h('div.searchbox', {}, icon('search', 'search-ico'), this.search), this.need, this.count, h('div.spacer'), this.note), this.scroll)); this.el.style.setProperty('--cols', COLS.map(([, , w]) => (typeof w === 'number' ? `${w}px` : w)).join(' '));
    this.scroll.addEventListener('scroll', () => this.paint(), { passive: true }); new ResizeObserver(() => this.paint()).observe(this.scroll); this.scroll.addEventListener('keydown', (e) => this.keys(e));
    library.addEventListener('load', () => { this.fillTree(); this.fill(true); }); library.addEventListener('stems', () => { if (this.list === 'fits' || this.list === 'stems' || ['fit', 'voice', 'stems'].includes(this.sort?.col)) this.fill(); else this.paint(true); this.tell(); }); session.addEventListener('change', () => { const { p } = session; const k = [...p.tracks.map((t) => t.id), p.bpm, p.key].join(); if (k === this.key) return; const first = !this.key || !p.tracks.length !== !this.had; this.key = k; this.had = p.tracks.length; if (this.list === 'fits' || this.sort?.col === 'fit' || first) this.fill(); else this.paint(true); }); preview.addEventListener('change', () => this.paint(true));
    this.fillTree(); this.fill();
  }

  // ---- the lists

  tracksOf(id) { const { library: l } = this; if (id === 'all') return l.tracks; if (id === 'stems') return l.tracks.filter((t) => l.has[t.id]); if (id === 'fits') return this.fitting(); return (l.lists?.get(id)?.trackIds ?? []).map((x) => l.get(x)).filter(Boolean); }
  /** With nothing on the timeline: every track that can be the start of one. */
  fitting() { const { library: l, session } = this; const { p } = session; const used = new Set(p.tracks.map((t) => t.id)); return p.tracks.length ? l.tracks.filter((t) => !used.has(t.id) && l.fit(t, p)?.ok) : l.tracks.filter((t) => l.usable(t)); }
  get listed() { return this.tracksOf(this.list); }
  show(id) { this.list = id; if (id === 'fits') this.sort = { col: 'fit', down: true }; else if (this.sort?.col === 'fit') this.sort = null; this.need.firstChild.checked = id === 'fits'; this.fillTree(); this.fill(true); }
  fillTree() {
    const { library: l } = this; const item = (id, name, ico, depth = 0, n = null, folder = null) => h(`div.tree-item${this.list === id ? '.active' : ''}`, { style: { paddingLeft: `${10 + depth * 14}px` }, title: name, onclick: () => { if (folder) { if (this.openLists.has(folder)) this.openLists.delete(folder); else this.openLists.add(folder); this.fillTree(); } else this.show(id); } }, h('span', {}, folder ? h('span.twisty', {}, this.openLists.has(folder) ? '▾' : '▸') : null, icon(ico), h('span.tn', {}, name)), n === null ? null : h('span.count-badge', {}, n));
    const walk = (list, depth) => list.flatMap((p) => { const folder = p.type === 'folder'; return [item(p.id, p.name, folder ? 'folder' : 'playlist', depth, folder ? null : p.trackIds.length, folder ? p.id : null), ...(folder && this.openLists.has(p.id) ? walk(p.children, depth + 1) : [])]; });
    this.tree.replaceChildren(item('all', tx('Collection'), 'collection', 0, l.tracks.length), item('stems', tx('With stems'), 'wave', 0, Object.keys(l.has).length || null), item('fits', tx('Goes with the mashup'), 'sparkle'), ...(l.playlists.length ? [h('div.tree-head', {}, 'Playlists')] : []), ...walk(l.playlists, 0));
  }
  value(t, col) { const { library: l } = this; if (col === 'fit') { const f = l.fit(t, this.session.p); return f ? (f.ok ? f.score : -1) : -2; } if (col === 'voice') return l.sung(t) ?? -1; if (col === 'stems') return l.has[t.id] ? (l.info[t.id]?.fault ? 1 : l.info[t.id]?.quality === 'hq' ? 3 : 2) : 0; if (col === 'time') return t.duration ?? 0; if (col === 'bpm') return t.bpm ?? 0; if (col === 'key') return t.key ? Number.parseInt(t.key, 10) + (t.key.endsWith('B') ? 0.5 : 0) : 99; return String(t[col] ?? '').toLowerCase(); }
  fill(top = false) {
    let l = this.library.search(this.query ?? '', this.listed); const { sort } = this; if (sort) { const v = new Map(l.map((t) => [t, this.value(t, sort.col)])); const d = sort.down ? -1 : 1; l = [...l].sort((a, b) => { const x = v.get(a); const y = v.get(b); return (x < y ? -1 : x > y ? 1 : 0) * d; }); } this.rows = l; if (top) this.scroll.scrollTop = 0; this.body.style.height = `${l.length * ROW}px`; this.drawHead(); this.tell(); this.paint(true);
  }
  drawHead() { this.head.replaceChildren(...COLS.map(([id, name]) => h(`div.th.c-${id}`, { title: id === 'fit' ? tx('How well its voice goes over the music of the mashup: key, tempo, length of what is sung, sound') : id === 'voice' ? tx('The longest sung part') : name, onclick: () => { if (!name) return; const down = this.sort?.col === id ? !this.sort.down : ['fit', 'voice', 'stems', 'bpm'].includes(id); this.sort = this.sort?.col === id && this.sort.down !== ['fit', 'voice', 'stems', 'bpm'].includes(id) ? null : { col: id, down }; this.fill(true); } }, name, this.sort?.col === id ? h('span.sort', {}, this.sort.down ? ' ▾' : ' ▴') : null))); }
  tell() {
    const { library: l } = this; put(this.count, this.rows.length === 1 ? tx('1 track') : tx`${this.rows.length} tracks`); put(this.note, !l.found ? '' : l.reading ? tx('Reading the stems…') : l.stemsRootOk === false ? tx('The stems folder is not there: is its drive plugged in?') : '');
    const why = !l.found ? tx('Reboxed is not installed on this computer, or its collection is empty. Remashed uses the tracks and the stems of Reboxed.') : this.rows.length ? '' : this.query ? tx('No track by that name here.') : this.list === 'fits' ? (l.reading ? tx('Reading the stems…') : this.session.p.tracks.length ? tx('No voice of the collection goes with this mashup: closer tempo or key are needed.') : tx('No track with stems yet: make them in Reboxed.')) : tx('This list is empty.'); this.none.hidden = !why; put(this.none, why);
  }

  // ---- the rows

  make() {
    const cell = (id, ...c) => h(`div.td.c-${id}`, {}, ...c); const hear = h('button.icon.hear', { type: 'button', title: tx('Listen') }, icon('play')); const img = h('img.thumb', { alt: '' }); const c = { hear, img, title: cell('title'), artist: cell('artist'), bpm: cell('bpm'), key: cell('key'), time: cell('time'), stems: cell('stems'), voice: cell('voice'), fit: cell('fit') };
    const el = h('div.tr', {}, cell('hear', hear), cell('art', img), c.title, c.artist, c.bpm, c.key, c.time, c.stems, c.voice, c.fit); const r = { el, c, t: null, i: -1 };
    hear.onclick = (e) => { e.stopPropagation(); this.listen(r.t); }; el.onpointerdown = (e) => this.grab(e, r); el.ondblclick = (e) => { if (!e.target.closest('button')) this.use(r.t); }; el.oncontextmenu = (e) => { e.preventDefault(); this.choose(r.i); this.menu(e, r.t); }; this.body.append(el); return r;
  }
  paint(all = false) {
    const top = this.scroll.scrollTop; const h2 = this.scroll.clientHeight; const a = Math.max(0, Math.floor((top - 22) / ROW) - 2); const z = Math.min(this.rows.length, Math.ceil((top + h2) / ROW) + 2); const free = this.pool.filter((r) => r.i < a || r.i >= z || this.rows[r.i] !== r.t); const have = new Map(this.pool.filter((r) => !free.includes(r)).map((r) => [r.i, r]));
    for (let i = a; i < z; i++) { let r = have.get(i); const fresh = !r; if (!r) { r = free.pop(); if (!r) { r = this.make(); this.pool.push(r); } } if (fresh || all) this.row(r, i); } for (const r of free) if (r.i >= 0) { r.i = -1; r.t = null; r.el.hidden = true; }
  }
  row(r, i) {
    const t = this.rows[i]; const { library: l, session } = this; const { p } = session; const { c } = r; const moved = r.t !== t; r.t = t; r.i = i; r.el.hidden = false; const mine = p.tracks.find((x) => x.id === t.id); const f = l.fit(t, p); const info = l.info[t.id]; const has = l.has[t.id]; r.el.style.transform = `translateY(${i * ROW}px)`; r.el.className = `tr${i % 2 ? ' alt' : ''}${this.sel === t.id ? ' sel' : ''}${mine ? ' loaded' : ''}`; if (mine) r.el.style.setProperty('--row-deck', REF_COLOR[mine.ref]);
    if (moved) { put(c.title, t.title); c.title.title = t.title; put(c.artist, t.artist ?? ''); put(c.bpm, t.bpm ? String(Math.round(t.bpm * 10) / 10) : '–'); c.key.replaceChildren(keyPill(t.key)); put(c.time, t.duration ? fmtTime(t.duration).replace(/^0/, '') : ''); this.picture(r, t); }
    const on = this.preview.key === `row|${t.id}`; if (c.hear.on !== on) { c.hear.on = on; c.hear.classList.toggle('on', on); c.hear.replaceChildren(icon(on ? 'stop' : 'play')); }
    c.bpm.classList.toggle('bpm-fit', p.tracks.length > 0 && !mine && bpmFits(t.bpm, p.bpm)); put(c.stems, !has ? '–' : !info ? '…' : info.fault ? tx('faulty') : info.quality === 'fast' ? 'FAST' : 'HQ'); c.stems.classList.toggle('bad', !!info?.fault); c.stems.title = info?.fault ? tx('These stems have a fault (holes or distortion): make them again in Reboxed') : ''; const bars = l.sung(t); put(c.voice, bars === null ? '' : bars ? tx`${bars} bars` : '–');
    const text = mine ? tx`in the mashup · ${mine.ref}` : !f ? '' : fitText(f); c.fit.className = `td c-fit${f?.ok && !mine ? ' ok' : ''}`; c.fit.style.setProperty('--fit', f?.ok ? f.score / 100 : 0); put(c.fit, text); c.fit.title = f?.ok ? tx`${f.score} out of 100` : '';
  }
  async picture(r, t) { const { img } = r.c; const known = this.art.get(t.id); img.classList.toggle('gone', !known); if (known !== undefined) { if (known) img.src = known; return; } clearTimeout(r.later); r.later = setTimeout(async () => { if (r.t !== t) return; const b = await window.rm.lib.artwork(t.id).catch(() => null); const url = b ? URL.createObjectURL(new Blob([b])) : null; this.art.set(t.id, url); if (this.art.size > 600) { const [k, u] = this.art.entries().next().value; this.art.delete(k); if (u) URL.revokeObjectURL(u); } if (r.t === t && url) { img.src = url; img.classList.remove('gone'); } }, 60); }

  // ---- what is done with them

  choose(i) { const t = this.rows[i]; if (!t) return; this.sel = t.id; const y = i * ROW; const s = this.scroll; if (y < s.scrollTop) s.scrollTop = y; else if (y + ROW + 24 > s.scrollTop + s.clientHeight) s.scrollTop = y + ROW + 24 - s.clientHeight; this.paint(true); }
  keys(e) { const i = this.rows.findIndex((t) => t.id === this.sel); const go = { ArrowDown: 1, ArrowUp: -1, PageDown: 12, PageUp: -12 }[e.key]; if (go) { e.preventDefault(); e.stopPropagation(); this.choose(Math.max(0, Math.min(this.rows.length - 1, i + go))); } else if (e.key === 'Enter' && i >= 0) { e.preventDefault(); e.stopPropagation(); this.use(this.rows[i]); } }
  /** From where someone sings, or from the first third: what tells a track apart. */
  listen(t) { const v = this.library.vocals(t.id); const from = v?.length ? Math.max(0, v[0][0] - 1) : (t.duration ?? 0) * 0.3; this.preview.toggle(`row|${t.id}`, t.id, null, from); }
  use(t) { closeMenu(); this.preview.stop(); this.run.add(t.id); }
  grab(e, r) {
    if (e.button !== 0 || e.target.closest('button')) return; const { t } = r; const { timeline, session } = this; const len = () => (session.p.tracks.length ? 32 : 128); const unit = session.p.tracks.length ? 'block' : 4;
    carry(e, { label: t.title, over: (x, y) => { if (!session.p.tracks.length) return timeline.inside(x, y); return !!timeline.land(x, y, len(), () => true, unit); }, drop: (x, y) => { const to = session.p.tracks.length ? timeline.land(x, y, len(), () => true, unit) : null; timeline.unland(); this.run.drop(t.id, to?.beat ?? 0); }, away: () => timeline.unland(), click: () => this.choose(r.i) });
  }
  menu(e, t) {
    const { session, library: l } = this; const mine = session.p.tracks.find((x) => x.id === t.id); const n = session.p.tracks.length; const sings = (l.sung(t) ?? 0) >= 8;
    contextMenu(e.clientX, e.clientY, mine ? [{ label: tx('Show it on the timeline'), icon: 'wave', action: () => session.select({ source: mine.ref }) }, { label: tx('Remove from the mashup'), icon: 'trash', action: () => session.removeSource(mine.ref) }, '-', { label: tx('Listen'), icon: 'play', action: () => this.listen(t) }] : [
      { label: n ? tx('Add to the mashup') : tx('Start a mashup with it'), icon: 'plus', action: () => this.use(t) }, n ? { label: tx('Use its voice'), icon: 'vocals', disabled: !sings, action: () => this.run.add(t.id, { how: 'voice' }) } : null, n ? { label: tx('Use it as the music'), icon: 'note', disabled: !l.has[t.id], action: () => this.run.add(t.id, { how: 'music' }) } : null, n ? { label: tx('Add without placing it'), icon: 'link', action: () => this.run.add(t.id, { how: 'only' }) } : null, '-', { label: tx('Listen'), icon: 'play', action: () => this.listen(t) }, { label: tx('New mashup with it'), icon: 'fresh', disabled: !n, action: () => this.run.freshWith(t.id) },
    ]);
  }
}
