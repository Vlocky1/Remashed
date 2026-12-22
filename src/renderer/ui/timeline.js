// The timeline: a ruler in bars, a row per source and part, the master at the bottom. Clips show their real
// sound, actions sit on their row as blocks. Whatever is dragged is shown exactly as it will be: the
// operation is tried on the project at each move, and kept only on release.
import { ACTIONS, ACTION_TYPES } from '../../shared/actions.js';
import { toBeatgrid } from '../../shared/beatgrid.js';
import { tx } from '../../shared/i18n.js';
import { apply, blockLines, endOf, lengthOf, MASTER, MUSIC, PARTS, snap, together, trackOf } from '../../shared/project.js';
import { sectionsOf, takes } from '../../shared/propose.js';
import { contextMenu, h, promptText } from './dom.js';
import { icon } from './icons.js';
import { ACTION_HELP, ACTION_ICON, ACTION_NAME, BLOCK_COLOR, BLOCK_NAME, choices, keyPill, lengthName, PART_COLOR, PART_ICON, PART_NAME, place, REF_COLOR, valueName } from './names.js';
import { peakIn } from './waves.js';

const HEAD = 184; const ROW = { S: 36, M: 50, L: 76 }; const SRC = 24; const TOTAL = 28; const ACT = 14; const EDGE = 7;
const MOST = 160; // px a beat, at the closest
const alpha = (hex, a) => `${hex}${Math.round(a * 255).toString(16).padStart(2, '0')}`;
const same = (a, b) => !!a && a.length === b.length && a.every((x, i) => x === b[i]);

export class Timeline extends EventTarget {
  constructor({ session, player, waves, settings }) {
    super(); Object.assign(this, { session, player, waves, settings }); this.ppb = 4; this.sx = 0; this.W = 600; this.k = 1; this.open = new Set(); this.preview = null; this.rows = []; this.views = new Map(); this.follow = true; this.fitted = true; this.colors = {};
    const ctl = (name, title, fn) => h('button.icon', { type: 'button', title, onclick: fn }, icon(name));
    this.corner = h('div.tl-corner', {}, ctl('zoomout', tx('Zoom out'), () => this.zoom(1 / 1.5)), ctl('zoomin', tx('Zoom in'), () => this.zoom(1.5)), ctl('fit', tx('See everything'), () => this.fit()), h('div.spacer'), ...['S', 'M', 'L'].map((x) => h('button.tl-size', { type: 'button', dataset: { size: x }, title: tx('Height of the lanes'), onclick: () => { settings.lanes = x; settings.save(); this.render(); } }, x)));
    this.rcanvas = h('canvas'); this.marks = h('div.tl-marks'); this.loopEl = h('div.tl-loop', {}, h('i.l'), h('i.r')); this.rph = h('div.tl-rph'); this.ruler = h('div.tl-ruler', {}, this.rcanvas, this.loopEl, this.marks, this.rph);
    this.gridCanvas = h('canvas.tl-grid'); this.ph = h('div.tl-ph'); this.guide = h('div.tl-guide', { hidden: true }); this.band = h('div.tl-band', { hidden: true }); this.loopArea = h('div.tl-looparea'); this.over = h('div.tl-over', {}, this.loopArea, this.guide, this.band, this.ph);
    this.rowsEl = h('div.tl-rows', {}, this.gridCanvas, this.over); this.empty = h('div.tl-empty', { hidden: true }); this.body = h('div.tl-body', { tabIndex: -1 }, this.rowsEl, this.empty); this.inner = h('i'); this.bar = h('div.tl-hbar', {}, this.inner);
    this.el = h('section.tl', {}, h('div.tl-top', {}, this.corner, this.ruler), this.body, this.bar);
    session.addEventListener('change', () => this.render()); session.addEventListener('select', () => this.render()); session.addEventListener('fresh', () => { this.open.clear(); this.fitted = true; this.fit(); }); waves.addEventListener('change', () => this.paintSoon()); player.addEventListener('state', () => { this.renderLoop(); this.paintSoon(); });
    window.addEventListener('remashed-theme', () => this.readColors()); new ResizeObserver(() => this.resize()).observe(this.body);
    this.bar.addEventListener('scroll', () => { if (this.quietBar) { this.quietBar = false; return; } this.scroll(this.bar.scrollLeft, true); }); this.body.addEventListener('wheel', (e) => this.wheel(e), { passive: false }); this.ruler.addEventListener('wheel', (e) => this.wheel(e), { passive: false });
    this.rowsEl.addEventListener('pointerdown', (e) => this.down(e)); this.rowsEl.addEventListener('dblclick', (e) => this.twice(e)); this.rowsEl.addEventListener('contextmenu', (e) => this.menu(e)); this.ruler.addEventListener('pointerdown', (e) => this.rulerDown(e)); this.ruler.addEventListener('dblclick', (e) => { if (!e.target.closest('.tl-mark, .tl-loop')) this.addMark(this.snapped(this.beatOf(e.clientX))); }); this.ruler.addEventListener('contextmenu', (e) => this.rulerMenu(e));
    this.readColors();
  }

  /** The project as it is shown: with what is being dragged. */
  get p() { return this.preview ?? this.session.p; }
  get total() { return Math.max(128, lengthOf(this.p) + 32); }
  get least() { return Math.max(0.05, this.W / this.total); }
  readColors() { const s = getComputedStyle(document.documentElement); const c = (n) => s.getPropertyValue(n).trim() || '#888'; this.colors = { v: (this.colors.v ?? 0) + 1, bg: c('--bg'), bg2: c('--bg-2'), panel: c('--panel'), line: c('--line'), line2: c('--line-2'), text: c('--text'), text2: c('--text-2'), dim: c('--dim'), faint: c('--faint'), accent: c('--accent'), accent2: c('--accent-2') }; this.paintSoon(); }

  // ---- where things are

  resize() { const W = Math.max(100, this.body.clientWidth - HEAD); const k = devicePixelRatio || 1; if (W === this.W && k === this.k && this.H === this.body.clientHeight) return; this.W = W; this.k = k; this.H = this.body.clientHeight; if (this.fitted) this.fit(); else { this.scroll(this.sx); this.render(); } }
  beatOf(x) { return Math.max(0, (x - this.body.getBoundingClientRect().left - HEAD + this.sx) / this.ppb); }
  rowAt(y) { const t = y - this.rowsEl.getBoundingClientRect().top; return this.rows.find((r) => t >= r.y && t < r.y + r.h) ?? null; }
  /** Inside the lanes? {row, beat} or null. */
  spot(x, y) { const r = this.body.getBoundingClientRect(); if (x < r.left + HEAD || x > r.right || y < r.top || y > r.bottom) return null; const row = this.rowAt(y); return row ? { row, beat: this.beatOf(x) } : null; }
  inside(x, y) { const r = this.body.getBoundingClientRect(); return x > r.left && x < r.right && y > r.top && y < r.bottom; }
  get unit() { return this.settings.snap ?? 4; }
  snapped(beat, free = false) { return free ? Math.round(beat * 100) / 100 : snap(this.session.p, beat, this.unit === 0 ? 0 : this.unit); }
  /** A place to click: never coarser than what the eye can aim at. */
  aim(beat, free = false) { const u = this.unit; const fine = this.ppb >= 24 ? 1 : 4; return free ? beat : snap(this.session.p, beat, u === 'block' || u > fine ? fine : u || 0.25); }

  fit() { this.fitted = true; this.ppb = Math.min(MOST, this.least); this.sx = 0; this.render(); this.syncBar(); }
  zoom(k, x = null) { const at = x === null ? (this.inView(this.player.beat) ? this.player.beat * this.ppb - this.sx : this.W / 2) : x; const beat = (at + this.sx) / this.ppb; const ppb = Math.min(MOST, Math.max(this.least, this.ppb * k)); if (ppb === this.ppb) return; this.fitted = ppb <= this.least * 1.001; this.ppb = ppb; this.sx = this.bound(beat * ppb - at); this.render(); this.syncBar(); }
  bound(sx) { return Math.max(0, Math.min(sx, this.total * this.ppb - this.W)); }
  scroll(sx, byHand = false) { const x = this.bound(sx); if (byHand) this.follow = this.inView(this.player.beat, x); if (x === this.sx) return; this.sx = x; this.syncBar(); this.paintSoon(); }
  inView(beat, sx = this.sx) { const x = beat * this.ppb - sx; return x >= 0 && x <= this.W; }
  show(beat) { if (!this.inView(beat)) this.scroll(beat * this.ppb - this.W * 0.2); }
  syncBar() { const w = Math.ceil(this.total * this.ppb); if (this.innerW !== w) { this.innerW = w; this.inner.style.width = `${w}px`; } if (Math.abs(this.bar.scrollLeft - this.sx) > 1) { this.quietBar = true; this.bar.scrollLeft = this.sx; if (Math.abs(this.bar.scrollLeft - this.sx) > 1.5) this.quietBar = false; } this.bar.classList.toggle('still', this.fitted); }
  wheel(e) {
    if (e.ctrlKey || e.altKey) { e.preventDefault(); this.zoom(Math.exp(-e.deltaY * 0.0022), Math.max(0, Math.min(this.W, e.clientX - this.body.getBoundingClientRect().left - HEAD))); return; }
    const x = e.deltaX || (e.shiftKey ? e.deltaY : 0); const tall = this.body.scrollHeight > this.body.clientHeight + 1; if (x || !tall) { e.preventDefault(); this.scroll(this.sx + (x || e.deltaY), true); }
  }

  /** The rows of now: for each source its title (its own actions sit there), then its lanes; the master last. */
  layout() {
    const { p } = this; const H = ROW[this.settings.lanes] ?? ROW.M; const rows = []; let y = 0; const put = (r) => { rows.push({ ...r, y }); y += r.h; };
    for (const t of p.tracks) {
      put({ id: t.ref, kind: 'src', t, lane: t.ref, h: SRC }); const used = new Set(p.clips.filter((c) => c.track === t.ref).map((c) => c.part)); for (const l of [...p.actions.map((a) => a.lane), ...Object.keys(p.mix)]) if (l.startsWith(`${t.ref}:`)) used.add(l.slice(2));
      if (!t.stems) { put({ id: `${t.ref}:full`, kind: 'lane', t, parts: ['full'], name: 'full', h: H }); continue; }
      if (this.open.has(t.ref)) { for (const part of PARTS) put({ id: `${t.ref}:${part}`, kind: 'lane', t, parts: [part], name: part, h: H }); if (used.has('full')) put({ id: `${t.ref}:full`, kind: 'lane', t, parts: ['full'], name: 'full', h: H }); continue; }
      const none = !used.size; if (none || MUSIC.some((x) => used.has(x))) put({ id: `${t.ref}:music`, kind: 'lane', t, parts: MUSIC, name: 'music', h: H + 4 }); if (none || used.has('vocals')) put({ id: `${t.ref}:vocals`, kind: 'lane', t, parts: ['vocals'], name: 'vocals', h: H }); if (used.has('full')) put({ id: `${t.ref}:full`, kind: 'lane', t, parts: ['full'], name: 'full', h: H });
    }
    if (p.tracks.length) put({ id: MASTER, kind: 'total', lane: MASTER, h: TOTAL }); this.rows = rows; this.height = y;
  }

  // ---- drawing

  render() {
    this.layout(); const { p } = this; this.empty.hidden = p.tracks.length > 0; this.rowsEl.style.height = `${this.height}px`; const seen = new Set(); if (this.fitted) { this.ppb = Math.min(MOST, this.least); this.sx = 0; } else { this.ppb = Math.max(this.ppb, this.least); this.sx = this.bound(this.sx); }
    for (const b of this.corner.querySelectorAll('.tl-size')) b.classList.toggle('on', b.dataset.size === (this.settings.lanes ?? 'M'));
    for (const r of this.rows) { seen.add(r.id); let v = this.views.get(r.id); if (!v) { v = this.makeRow(r); this.views.set(r.id, v); this.rowsEl.insertBefore(v.el, this.over); } v.el.style.transform = `translateY(${r.y}px)`; v.el.style.height = `${r.h}px`; this.renderHead(r, v); this.renderItems(r, v); }
    for (const [id, v] of this.views) if (!seen.has(id)) { v.el.remove(); this.views.delete(id); }
    this.renderMarks(); this.renderLoop(); this.syncBar(); this.paintSoon();
  }
  makeRow(r) { const canvas = r.kind === 'lane' ? h('canvas') : null; const items = h('div.tl-items'); const head = h('div.tl-rhead'); return { canvas, items, head, el: h(`div.tl-row.${r.kind}`, { dataset: { row: r.id } }, h('div.tl-view', {}, canvas, items), head), list: new Map() }; }

  renderHead(r, v) {
    const { p, session } = this; const mix = (l) => p.mix[l] ?? {}; const lanes = r.kind === 'lane' ? r.parts.map((x) => `${r.t.ref}:${x}`) : [r.lane]; const muted = lanes.every((l) => mix(l).mute); const solo = r.kind === 'lane' && lanes.every((l) => session.solo.has(l)); const gain = mix(lanes[0]).gain ?? 0; const picked = r.kind === 'src' && session.sel.source === r.t.ref;
    const sig = [r.kind, r.t?.title, r.t?.key, r.t?.pitch, r.t && this.open.has(r.t.ref), muted, solo, gain, picked, r.t && session.missing.has(r.t.ref)]; if (same(v.hsig, sig)) return; v.hsig = sig; const { head } = v; if (head.contains(document.activeElement) && document.activeElement.type === 'range') return; head.className = `tl-rhead${muted ? ' muted' : ''}${picked ? ' sel' : ''}`;
    const small = (cls, on, text, title, fn) => h(`button.tl-ms.${cls}${on ? '.on' : ''}`, { type: 'button', title, onclick: (e) => { e.stopPropagation(); fn(); } }, text); const setMute = () => session.edit(lanes.map((lane) => ({ do: 'setLane', lane, mute: !muted })), muted ? tx('Unmute') : tx('Mute'));
    const slider = () => { const el = h('input.fader.tl-gain', { type: 'range', min: -30, max: 6, step: 0.5, value: Math.max(-30, gain), title: `${gain > 0 ? '+' : ''}${gain} dB` }); el.oninput = () => { const g = Number(el.value); el.title = `${g > 0 ? '+' : ''}${g} dB`; session.edit(lanes.map((lane) => ({ do: 'setLane', lane, gain: g <= -30 ? -60 : g })), tx('Level'), { merge: `gain ${r.id}` }); }; el.ondblclick = () => session.edit(lanes.map((lane) => ({ do: 'setLane', lane, gain: 0 })), tx('Level')); el.onchange = () => { el.blur(); v.hsig = null; this.renderHead(r, v); }; el.onpointerdown = (e) => e.stopPropagation(); return el; };
    if (r.kind === 'src') {
      const { t } = r; const col = REF_COLOR[t.ref]; head.style.setProperty('--ref', col); head.replaceChildren(h('button.icon.tl-fold', { type: 'button', title: this.open.has(t.ref) ? tx('Fold the parts') : tx('Show drums, bass and melody apart'), onclick: (e) => { e.stopPropagation(); if (this.open.has(t.ref)) this.open.delete(t.ref); else this.open.add(t.ref); this.render(); } }, this.open.has(t.ref) ? '▾' : '▸'), h('b.ref', {}, t.ref), h('span.tl-title', { title: `${t.title}${t.artist ? ` – ${t.artist}` : ''}` }, t.title), session.missing.has(t.ref) ? h('span.tl-warn', { title: tx('Not in the collection any more: silent') }, icon('warn')) : keyPill(t.key), small('m', muted, 'M', tx('Mute the whole track'), setMute));
    } else if (r.kind === 'lane') head.replaceChildren(h('span.tl-part', { style: { '--part': r.name === 'music' ? 'var(--text-2)' : PART_COLOR[r.name] } }, icon(PART_ICON[r.name]), h('span', {}, PART_NAME[r.name])), slider(), small('m', muted, 'M', tx('Mute'), setMute), small('s', solo, 'S', tx('Hear only this (it changes nothing in the mashup)'), () => session.setSolo(lanes, !solo)));
    else head.replaceChildren(h('span.tl-part', {}, icon('mixer'), h('span', {}, tx('Master'))), slider());
  }

  /** The clips of a row, those that go together as one block. */
  blocksOf(r) {
    const { p } = this; const list = p.clips.filter((c) => c.track === r.t.ref && r.parts.includes(c.part)); if (r.parts.length === 1) return list.map((c) => ({ key: c.id, clips: [c], y: 0, h: r.h })); const by = new Map(); const one = r.h / r.parts.length;
    for (const c of list) { const k = `${c.group ?? c.id}|${c.at}|${c.len}|${c.from}`; const b = by.get(k); if (b) b.push(c); else by.set(k, [c]); }
    return [...by.values()].flatMap((l) => (l.length === r.parts.length ? [{ key: l.map((c) => c.id).join('+'), clips: l, y: 0, h: r.h }] : l.map((c) => ({ key: c.id, clips: [c], y: r.parts.indexOf(c.part) * one, h: one }))));
  }
  renderItems(r, v) {
    const { p, ppb, session } = this; const { sel } = session; const seen = new Set(); const place2 = (key, make, fill) => { seen.add(key); let el = v.list.get(key); if (!el) { el = make(); v.list.set(key, el); v.items.append(el); } fill(el); };
    if (r.kind === 'lane') for (const b of this.blocksOf(r)) {
      const c = b.clips[0]; const w = Math.max(2, c.len * ppb - 1);
      place2(b.key, () => h('div.clip', {}, h('i.edge.l'), h('i.edge.r'), h('i.fadeh.l', { title: tx('Fade in') }), h('i.fadeh.r', { title: tx('Fade out') }), h('span.clip-tag')), (el) => {
        el.dataset.ids = b.clips.map((x) => x.id).join(' '); el.style.transform = `translate(${c.at * ppb}px, ${b.y + 1}px)`; el.style.width = `${w}px`; el.style.height = `${b.h - 2}px`; el.style.setProperty('--ref', REF_COLOR[c.track]); const on = b.clips.some((x) => sel.clips.has(x.id)); el.classList.toggle('sel', on); el.classList.toggle('muted', b.clips.every((x) => x.mute)); el.classList.toggle('tiny', w < 30);
        const [, , fl, fr, tag] = el.children; fl.style.transform = `translateX(${Math.min(w - 8, c.fadeIn * ppb)}px)`; fr.style.transform = `translateX(${-Math.min(w - 8, c.fadeOut * ppb)}px)`; const text = [c.mute ? tx('muted') : '', c.gain ? `${c.gain > 0 ? '+' : ''}${Math.round(c.gain * 10) / 10} dB` : '', c.pitch && c.pitch !== r.t.pitch ? `${c.pitch > 0 ? '+' : ''}${c.pitch} st` : ''].filter(Boolean).join(' · '); if (tag.shownText !== text) { tag.shownText = text; tag.textContent = text; }
      });
    }
    // two actions at the same time on a row sit one above the other
    const list = p.actions.filter((a) => (r.kind === 'lane' ? r.parts.some((x) => a.lane === `${r.t.ref}:${x}`) : a.lane === r.lane)); const ends = []; const groups = new Map(); for (const a of list) { const k = r.kind === 'lane' && r.parts.length > 1 ? `${a.type}|${a.at}|${a.len}|${a.value}` : a.id; const g = groups.get(k); if (g) g.push(a); else groups.set(k, [a]); }
    for (const g of groups.values()) { const [a] = g; let slot = ends.findIndex((z) => z <= a.at + 1e-6); if (slot < 0) { slot = ends.length; ends.push(0); } ends[slot] = endOf(a); a.slot = slot; }
    const n = Math.max(1, ends.length); const room = r.kind === 'lane' ? Math.min(ACT, (r.h * 0.62) / n) : Math.min(ACT + 4, (r.h - 4) / n);
    for (const g of groups.values()) {
      const [a] = g; const slot = a.slot; delete a.slot; const w = Math.max(6, a.len * ppb - 1); const top = r.kind === 'lane' ? r.h - 3 - (slot + 1) * room : 2 + ((r.h - 4 - n * room) / 2) + slot * room;
      place2(`act ${g.map((x) => x.id).join('+')}`, () => h('div.act', {}, h('i.edge.l'), h('i.edge.r'), icon(ACTION_ICON[a.type]), h('span')), (el) => {
        el.dataset.acts = g.map((x) => x.id).join(' '); el.className = `act k-${ACTIONS[a.type].kind}${g.some((x) => sel.actions.has(x.id)) ? ' sel' : ''}${w < 34 ? ' tiny' : ''}`; el.style.transform = `translate(${a.at * ppb}px, ${top}px)`; el.style.width = `${w}px`; el.style.height = `${room - 1}px`; const text = `${ACTION_NAME[a.type]}${a.value !== undefined && w > 92 ? ` ${valueName(a.type, a.value)}` : ''}`; const label = el.lastChild; if (label.shownText !== text) { label.shownText = text; label.textContent = text; } if (el.kindShown !== a.type) { el.kindShown = a.type; el.children[2].replaceWith(icon(ACTION_ICON[a.type])); } el.title = `${ACTION_NAME[a.type]} ${valueName(a.type, a.value)} · ${place(a.at)} · ${lengthName(a.len)}\n${ACTION_HELP[a.type]}`;
      });
    }
    for (const [key, el] of v.list) if (!seen.has(key)) { el.remove(); v.list.delete(key); }
  }

  renderMarks() {
    const { p, ppb, session } = this; this.marks.replaceChildren(...p.marks.map((m) => h(`div.tl-mark${session.sel.mark === m.id ? '.sel' : ''}`, { dataset: { mark: m.id }, title: `${m.name} · ${place(m.at)}`, style: { transform: `translateX(${m.at * ppb}px)` } }, h('span', {}, m.name))));
    // names that would run over the next one are cut
    const at = p.marks.map((m) => m.at * ppb); [...this.marks.children].forEach((el, i) => { el.style.maxWidth = `${Math.max(10, (at[i + 1] ?? Infinity) - at[i] - 2)}px`; });
  }
  renderLoop() { const l = this.player.loop; const { ppb } = this; for (const el of [this.loopEl, this.loopArea]) { el.hidden = !l; if (l) { el.style.width = `${l.len * ppb}px`; el.classList.toggle('on', l.on); } } this.placeLoop(); }
  placeLoop() { const l = this.player.loop; if (l) for (const el of [this.loopEl, this.loopArea]) el.style.transform = `translateX(${l.at * this.ppb - this.sx}px)`; }

  paintSoon() { if (!this.due) this.due = requestAnimationFrame(() => { this.due = 0; this.paint(); }); }
  sized(canvas, w, h2) { const { k } = this; const a = Math.round(w * k); const b = Math.round(h2 * k); if (canvas.width !== a || canvas.height !== b) { canvas.width = a; canvas.height = b; canvas.style.width = `${w}px`; canvas.style.height = `${h2}px`; } const c = canvas.getContext('2d'); c.setTransform(k, 0, 0, k, 0, 0); c.clearRect(0, 0, w, h2); return c; }
  /** Only what moved is drawn again. */
  paint() {
    const { p, W, k, sx, ppb, colors } = this; const move = `translateX(${-sx}px)`; if (this.moved !== move) { this.moved = move; this.marks.style.transform = move; } for (const v of this.views.values()) if (v.moved !== move) { v.moved = move; v.items.style.transform = move; }
    this.placeLoop(); this.placeHead(); const end = lengthOf(p); const g = [W, k, sx, ppb, colors.v, this.height, end, ...p.marks]; if (!same(this.gsig, g)) { this.gsig = g; this.paintGrid(end); this.paintRuler(end); }
    for (const r of this.rows) if (r.kind === 'lane') { const v = this.views.get(r.id); const clips = p.clips.filter((c) => c.track === r.t.ref && r.parts.includes(c.part)); const mute = r.parts.map((x) => !!(p.mix[`${r.t.ref}:${x}`]?.mute || p.mix[r.t.ref]?.mute)).join(); const s = [W, k, sx, ppb, colors.v, this.waves.v, r.h, p.bpm, mute, r.t, ...clips]; if (!same(v.sig, s)) { v.sig = s; this.paintLane(r, v, clips); } }
  }
  bars(fn, from = 0) { const { ppb, sx, W } = this; const a = Math.max(0, Math.floor(sx / ppb / 4) * 4 + from); const z = (sx + W) / ppb; for (let b = a; b <= z; b += 4) fn(b, b * ppb - sx); }
  paintGrid(end) {
    const { ppb, sx, W, colors, p } = this; const H = Math.max(1, this.height); const c = this.sized(this.gridCanvas, W, H); const lines = blockLines(p, Math.max(end, (sx + W) / ppb)); const x = (b) => Math.round((b * ppb - sx) * this.k) / this.k;
    c.fillStyle = alpha('#ffffff', 0.018); lines.forEach((b, i) => { if (i % 2) return; const a = b * ppb - sx; const z = (lines[i + 1] ?? this.total) * ppb - sx; if (z > 0 && a < W) c.fillRect(a, 0, z - a, H); });
    if (ppb >= 14) { c.fillStyle = alpha('#ffffff', 0.03); this.bars((b, px) => { for (let i = 1; i < 4; i++) c.fillRect(Math.round(px + i * ppb), 0, 1, H); }); } if (ppb * 4 >= 7) { c.fillStyle = alpha('#ffffff', 0.055); this.bars((b, px) => c.fillRect(Math.round(px), 0, 1, H)); }
    c.fillStyle = alpha('#ffffff', 0.13); if (ppb * 32 >= 10) for (const b of lines) { const px = x(b); if (px >= 0 && px <= W) c.fillRect(px, 0, 1, H); } c.fillStyle = alpha('#f29b26', 0.5); for (const m of p.marks) { const px = x(m.at); if (px >= 0 && px <= W) c.fillRect(px, 0, 1, H); }
    if (end) { const px = end * ppb - sx; if (px < W) { c.fillStyle = 'rgba(0,0,0,.28)'; c.fillRect(Math.max(0, px), 0, W, H); } } void colors;
  }
  paintRuler(end) {
    const { ppb, sx, W, colors, p } = this; const c = this.sized(this.rcanvas, W, 34); const lines = blockLines(p, Math.max(end, (sx + W) / ppb)); const y = 34; c.font = '600 10px "Segoe UI", sans-serif'; c.textBaseline = 'alphabetic';
    if (ppb * 4 >= 5) { c.fillStyle = colors.line2; this.bars((b, px) => c.fillRect(Math.round(px), y - 5, 1, 5)); } if (ppb >= 14) { c.fillStyle = colors.line; this.bars((b, px) => { for (let i = 1; i < 4; i++) c.fillRect(Math.round(px + i * ppb), y - 3, 1, 3); }); }
    let last = -100; const main = new Set(); for (const b of lines) { const px = b * ppb - sx; if (px < -40 || px > W) { continue; } main.add(b); c.fillStyle = colors.dim; c.fillRect(Math.round(px), y - 9, 1, 9); const text = String(Math.floor(b / 4) + 1); if (px - last > 26) { c.fillStyle = colors.text2; c.fillText(text, px + 3, y - 7); last = px + c.measureText(text).width; } }
    if (ppb * 4 >= 26) { const step = [4, 8, 16].find((s) => s * ppb >= 34) ?? 16; c.fillStyle = colors.dim; const list = lines.length ? lines : [0]; list.forEach((l, i) => { const z = list[i + 1] ?? this.total; for (let b = l + step; b < z - step / 2; b += step) { const px = b * ppb - sx; if (px > -30 && px < W) c.fillText(String(Math.floor(b / 4) + 1), px + 3, y - 7); } }); }
  }

  paintLane(r, v, clips) {
    const { W, ppb, sx, colors, k, p } = this; const H = r.h; const c = this.sized(v.canvas, W, H); const { t } = r; const one = H / r.parts.length; const g = toBeatgrid(t.grid); const steady = !g.beats; const spb = 60 / t.grid.bpm; const time = (b) => (steady ? g.firstBeat + b * spb : g.timeOf(b)); const trim = 10 ** ((t.trim ?? 0) / 40); const off = this.session.missing.has(t.ref);
    for (const cl of clips) {
      const i = r.parts.indexOf(cl.part); const y = i * one + 1; const hh = one - (i === r.parts.length - 1 ? 2 : 1) - (i ? 0 : 0); const x = cl.at * ppb - sx; const w = cl.len * ppb - 1; if (x > W || x + w < 0) continue; const mute = cl.mute || p.mix[`${t.ref}:${cl.part}`]?.mute || p.mix[t.ref]?.mute; const col = mute || off ? colors.faint : PART_COLOR[cl.part]; const a = Math.max(0, x); const z = Math.min(W, x + w);
      c.fillStyle = alpha(mute ? '#888888' : REF_COLOR[t.ref] ?? '#888888', mute ? 0.07 : 0.13); c.fillRect(a, y, z - a, hh); c.fillStyle = alpha(PART_COLOR[cl.part], mute ? 0.03 : 0.07); c.fillRect(a, y, z - a, hh);
      const bandH = i === 0 ? 3 : 0; if (bandH) { // the phrases of the source
        for (const b of t.blocks) { const s = Math.max(b.at, cl.from); const e = Math.min(b.at + b.beats, cl.from + cl.len); if (e <= s) continue; const bx = x + (s - cl.from) * ppb; const bz = x + (e - cl.from) * ppb; if (bz < 0 || bx > W) continue; c.fillStyle = alpha(BLOCK_COLOR[b.what] ?? '#888888', mute ? 0.3 : 0.9); c.fillRect(Math.max(bx, a), y, Math.min(bz, z) - Math.max(bx, a) - (bz - bx > 4 ? 1 : 0), bandH); }
        c.font = '700 8.5px "Segoe UI", sans-serif'; c.textBaseline = 'top'; for (const s of sectionsOf(t)) { const from = Math.max(s.at, cl.from); const to = Math.min(s.end, cl.from + cl.len); const bx = Math.max(x + (from - cl.from) * ppb, 0); const bz = x + (to - cl.from) * ppb; if (to <= from || bz - bx < 46 || bx > W) continue; c.fillStyle = alpha(BLOCK_COLOR[s.what] ?? '#888888', mute ? 0.4 : 0.95); c.fillText(BLOCK_NAME[s.what].toUpperCase(), bx + 4, y + 5); }
      }
      const wave = this.waves.of(t.id, cl.part); const mid = y + bandH + (hh - bandH) / 2; const half = (hh - bandH) / 2 - 1; const gain = 10 ** ((cl.gain ?? 0) / 40) * trim; const step = 1 / k; const n = Math.max(0, Math.floor((z - a) / step));
      if (wave && n > 1) { const ys = new Float32Array(n); const b0 = cl.from + (a - x) / ppb; const db = step / ppb; let t0 = time(b0); for (let q = 0; q < n; q++) { const t1 = time(b0 + (q + 1) * db); ys[q] = Math.max(0.35, Math.min(half, peakIn(wave, t0, t1) ** 0.75 * gain * half)); t0 = t1; } c.beginPath(); c.moveTo(a, mid - ys[0]); for (let q = 1; q < n; q++) c.lineTo(a + q * step, mid - ys[q]); for (let q = n - 1; q >= 0; q--) c.lineTo(a + q * step, mid + ys[q]); c.closePath(); c.fillStyle = alpha(col, mute || off ? 0.55 : 0.92); c.fill(); } else { c.fillStyle = alpha(col, 0.5); c.fillRect(a, mid, z - a, 1); }
      if (cl.part === 'vocals') { c.fillStyle = alpha(PART_COLOR.vocals, mute ? 0.25 : 0.75); for (const [s, e] of t.sung) { const s1 = Math.max(s, cl.from); const e1 = Math.min(e, cl.from + cl.len); if (e1 <= s1) continue; const bx = Math.max(a, x + (s1 - cl.from) * ppb); const bz = Math.min(z, x + (e1 - cl.from) * ppb); if (bz > bx) c.fillRect(bx, y + hh - 2, bz - bx, 2); } }
      for (const [len, side] of [[cl.fadeIn, 0], [cl.fadeOut, 1]]) if (len) { const fw = len * ppb; c.fillStyle = 'rgba(0,0,0,.5)'; c.strokeStyle = alpha('#ffffff', 0.6); c.lineWidth = 1; c.beginPath(); if (!side) { c.moveTo(x, y); c.lineTo(x + fw, y); c.lineTo(x, y + hh); } else { c.moveTo(x + w, y); c.lineTo(x + w - fw, y); c.lineTo(x + w, y + hh); } c.closePath(); c.fill(); c.beginPath(); if (!side) { c.moveTo(x, y + hh); c.lineTo(x + fw, y); } else { c.moveTo(x + w - fw, y); c.lineTo(x + w, y + hh); } c.stroke(); }
    }
  }
  placeHead() { const x = this.player.beat * this.ppb - this.sx; if (x === this.phx) return; this.phx = x; const out = x < -1 || x > this.W + 1; const t = `translateX(${out ? -50 : x}px)`; this.ph.style.transform = t; this.rph.style.transform = t; }
  /** At each picture while it plays: only the playhead moves; the page turns when it gets to the edge. */
  frame() {
    if (this.player.playing && this.follow && !this.dragging) { const x = this.player.beat * this.ppb - this.sx; if (x > this.W * 0.94 || x < 0) this.scroll(this.player.beat * this.ppb - this.W * 0.06); } else if (!this.follow && this.inView(this.player.beat)) this.follow = true; this.placeHead();
  }

  // ---- hands

  /** Follows the pointer until it is released: move(dx, dy, e) then done(moved, e); Escape gives up. */
  track(e, { move, done, giveUp = () => {} }) {
    const x0 = e.clientX; const y0 = e.clientY; const s0 = this.sx; let moved = false; let last = e; this.dragging = true; const tell = (ev) => { last = ev; if (!moved && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 4) return; moved = true; move(ev.clientX - x0 + this.sx - s0, ev.clientY - y0, ev); };
    const pull = setInterval(() => { if (!moved) return; const r = this.body.getBoundingClientRect(); const d = last.clientX > r.right - 22 ? 1 : last.clientX < r.left + HEAD + 16 && last.clientX > r.left + HEAD - 60 ? -1 : 0; if (d) { this.scroll(this.sx + d * 14); tell(last); } }, 40);
    const stop = () => { clearInterval(pull); this.dragging = false; window.removeEventListener('pointermove', tell); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', cancel); window.removeEventListener('keydown', key, true); }; const up = (ev) => { stop(); done(moved, ev); }; const cancel = () => { stop(); this.preview = null; giveUp(); this.render(); }; const key = (ev) => { if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); cancel(); } };
    window.addEventListener('pointermove', tell); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', cancel); window.addEventListener('keydown', key, true);
  }
  /** Shows what the operations would do; keeps the last ones that made sense. */
  attempt(ops) { if (!ops) { this.preview = null; this.tried = null; this.render(); return; } try { let { p } = this.session; for (const op of ops) p = apply(p, op).project; this.preview = p; this.tried = ops; this.render(); } catch { /* not possible there: it stays where it was */ } }
  keep(label) { const ops = this.tried; this.preview = null; this.tried = null; if (ops) this.session.edit(ops, label); else this.render(); }

  down(e) {
    if (e.button === 1) { e.preventDefault(); const s = this.sx; const top = this.body.scrollTop; const y0 = e.clientY; const x0 = e.clientX; this.track(e, { move: (_dx, _dy, ev) => { this.scroll(s - (ev.clientX - x0), true); this.body.scrollTop = top - (ev.clientY - y0); }, done: () => {} }); return; }
    if (e.button !== 0) return; this.body.focus({ preventScroll: true }); const rowEl = e.target.closest('.tl-row'); if (!rowEl) return; const row = this.rows.find((r) => r.id === rowEl.dataset.row); const head = e.target.closest('.tl-rhead');
    if (head) { if (!e.target.closest('button, input') && row.t) this.session.select({ source: row.t.ref }); return; }
    const clip = e.target.closest('.clip'); const act = e.target.closest('.act'); if (act) this.actDown(e, act.dataset.acts.split(' '), row); else if (clip) this.clipDown(e, clip.dataset.ids.split(' ')); else this.voidDown(e, row);
  }

  clipDown(e, ids) {
    const { session } = this; const { p, sel } = session; const list = p.clips.filter((c) => ids.includes(c.id)); if (!list.length) return; const [c] = list; const fade = e.target.classList.contains('fadeh') ? (e.target.classList.contains('l') ? 'fadeIn' : 'fadeOut') : null; const edge = !fade && e.target.classList.contains('edge') ? (e.target.classList.contains('l') ? 'start' : 'end') : null; const was = ids.some((x) => sel.clips.has(x)); const many = e.shiftKey || e.ctrlKey;
    if (!was && !many) session.select({ clips: ids }); const group = was || !many ? [...session.sel.clips] : together(p, ids); const acts = was ? [...sel.actions] : []; const copy = e.ctrlKey; const slip = e.altKey; const all = p.clips.filter((x) => group.includes(x.id)); const first = Math.min(...all.map((x) => x.at), ...p.actions.filter((x) => acts.includes(x.id)).map((x) => x.at));
    this.track(e, {
      move: (dx, _dy, ev) => {
        const d = dx / this.ppb; const free = ev.shiftKey;
        if (fade) { const v = Math.max(0, Math.min(c.len, free ? (fade === 'fadeIn' ? c.fadeIn + d : c.fadeOut - d) : Math.round((fade === 'fadeIn' ? c.fadeIn + d : c.fadeOut - d) * 2) / 2)); this.attempt([{ do: 'setClips', ids: group, [fade]: v }]); return; }
        if (edge) { const at = edge === 'start' ? c.at : endOf(c); const by = this.snapped(at + d, free) - at; this.attempt([{ do: 'trimClips', ids: together(p, ids), edge, by }]); return; }
        if (slip) { const from = c.from - (free ? d : Math.round(d)); this.attempt(all.filter((x) => x.track === c.track && x.at === c.at).map((x) => ({ do: 'setClips', id: x.id, from }))); return; }
        const by = Math.max(-first, this.snapped(first + d, free) - first); if (copy) { const from = Math.min(...all.map((x) => x.at)); this.attempt([{ do: 'duplicateClips', ids: group, at: from + by }, ...p.actions.filter((x) => acts.includes(x.id)).map((x) => ({ do: 'addAction', type: x.type, lane: x.lane, at: x.at + by, len: x.len, value: x.value }))]); } else this.attempt([{ do: 'moveClips', ids: group, by }, ...(acts.length ? [{ do: 'setAction', ids: acts, by }] : [])]);
      },
      done: (moved) => { if (moved) this.keep(fade ? tx('Fade') : edge ? tx('Trim') : slip ? tx('Move the sound inside') : copy ? tx('Copy') : tx('Move')); else if (many) session.select({ clips: ids }, { add: true }); else session.select({ clips: ids }, { alone: false }); },
    });
  }

  actDown(e, ids, row) {
    const { session } = this; const { p, sel } = session; const l = p.actions.filter((a) => ids.includes(a.id)); if (!l.length) return; const [a] = l; const edge = e.target.classList.contains('edge') ? (e.target.classList.contains('l') ? 'start' : 'end') : null; const was = ids.some((x) => sel.actions.has(x)); const many = e.shiftKey || e.ctrlKey; if (!was && !many) session.select({ actions: ids }); const group = was ? [...sel.actions] : ids; const clips = was ? [...sel.clips] : []; const copy = e.ctrlKey; const all = p.actions.filter((x) => group.includes(x.id)); const first = Math.min(...all.map((x) => x.at)); const fine = (b, free) => (free ? Math.round(b * 100) / 100 : snap(p, b, Math.min(this.unit === 'block' ? 1 : this.unit || 0.25, 1)));
    this.track(e, {
      move: (dx, _dy, ev) => {
        const d = dx / this.ppb; const free = ev.shiftKey; if (edge) { const len = edge === 'end' ? Math.max(0.125, fine(endOf(a) + d, free) - a.at) : null; const at = edge === 'start' ? Math.min(endOf(a) - 0.125, fine(a.at + d, free)) : null; this.attempt([edge === 'end' ? { do: 'setAction', ids, len } : { do: 'setAction', ids, at, len: endOf(a) - at }]); return; }
        const by = Math.max(-first, fine(first + d, free) - first); const to = this.spot(ev.clientX, ev.clientY)?.row; const lanes = to && to.id !== row.id && group.length === ids.length ? this.lanesFor(to) : null;
        if (copy) this.attempt((lanes ?? all.map((x) => x.lane)).map((lane, i) => { const x = all[Math.min(i, all.length - 1)]; return { do: 'addAction', type: x.type, lane, at: x.at + by, len: x.len, value: x.value }; }));
        else if (lanes) this.attempt([{ do: 'deleteActions', ids }, ...lanes.map((lane) => ({ do: 'addAction', type: a.type, lane, at: a.at + by, len: a.len, value: a.value }))]); else this.attempt([{ do: 'setAction', ids: group, by }, ...(clips.length ? [{ do: 'moveClips', ids: clips, by }] : [])]);
      },
      done: (moved) => { if (moved) { this.keep(edge ? tx`Length: ${ACTION_NAME[a.type]}` : copy ? tx('Copy') : tx`Move: ${ACTION_NAME[a.type]}`); } else session.select({ actions: ids }, { add: many }); },
    });
  }
  /** The lanes an action dropped on a row goes to: the three parts of folded music are done together. */
  lanesFor(row) { return row.kind === 'lane' ? row.parts.map((x) => `${row.t.ref}:${x}`) : [row.lane]; }

  voidDown(e, row) {
    const r0 = this.rowsEl.getBoundingClientRect(); const b0 = this.beatOf(e.clientX); const y0 = e.clientY - r0.top; const many = e.shiftKey || e.ctrlKey; const keep = many ? { clips: [...this.session.sel.clips], actions: [...this.session.sel.actions] } : { clips: [], actions: [] };
    this.track(e, {
      move: (_dx, _dy, ev) => {
        const b1 = this.beatOf(ev.clientX); const y1 = ev.clientY - r0.top; const [a, z] = [Math.min(b0, b1), Math.max(b0, b1)]; const [t, b] = [Math.min(y0, y1), Math.max(y0, y1)]; this.band.hidden = false; Object.assign(this.band.style, { transform: `translate(${a * this.ppb - this.sx}px, ${t}px)`, width: `${(z - a) * this.ppb}px`, height: `${b - t}px` }); const { p } = this.session; const hit = this.rows.filter((r) => r.y < b && r.y + r.h > t);
        const clips = p.clips.filter((c) => c.at < z && endOf(c) > a && hit.some((r) => r.kind === 'lane' && r.t.ref === c.track && r.parts.includes(c.part))).map((c) => c.id); const actions = p.actions.filter((x) => x.at < z && endOf(x) > a && hit.some((r) => this.lanesFor(r).includes(x.lane))).map((x) => x.id); this.session.select({ clips: [...keep.clips, ...clips], actions: [...keep.actions, ...actions] }, { alone: true });
      },
      done: (moved) => { this.band.hidden = true; if (moved) return; if (!many) this.session.select(row?.kind === 'src' ? { source: row.t.ref } : {}); this.player.seek(this.aim(b0, e.altKey)); }, giveUp: () => { this.band.hidden = true; },
    });
  }
  twice(e) { const clip = e.target.closest('.clip'); if (!clip) return; const c = this.session.p.clips.find((x) => clip.dataset.ids.split(' ').includes(x.id)); if (c) this.player.play(c.at); }

  rulerDown(e) {
    if (e.button !== 0) return; const markEl = e.target.closest('.tl-mark'); const { session, player } = this; const loop = player.loop;
    if (markEl) { const id = markEl.dataset.mark; const m = session.p.marks.find((x) => x.id === id); this.track(e, { move: (dx, _dy, ev) => this.attempt([{ do: 'setMark', id, at: this.snapped(m.at + dx / this.ppb, ev.shiftKey) }]), done: (moved) => { if (moved) this.keep(tx('Move the mark')); else { session.select({ mark: id }); player.seek(m.at); } } }); return; }
    if (e.target.closest('.tl-loop') && loop) { const side = e.target.classList.contains('l') ? 'l' : e.target.classList.contains('r') ? 'r' : null; const from = { ...loop }; let next = null; this.track(e, { move: (dx, _dy, ev) => { const d = dx / this.ppb; const u = (b) => Math.max(0, this.snapped(b, ev.shiftKey)); const at = side === 'r' ? from.at : Math.min(side === 'l' ? endOf(from) - 0.5 : Infinity, u(from.at + d)); const len = side === 'r' ? Math.max(0.5, u(endOf(from) + d) - from.at) : side === 'l' ? endOf(from) - at : from.len; next = { on: from.on, at, len }; player.loop = next; this.renderLoop(); }, done: (moved) => { player.loop = from; if (moved && next) player.setLoop(next); else player.setLoop({ ...from, on: !from.on }); }, giveUp: () => { player.loop = from; this.renderLoop(); } }); return; }
    const b0 = this.beatOf(e.clientX); let next = null; const before = player.loop; this.track(e, { move: (_dx, _dy, ev) => { const a = this.snapped(b0, ev.shiftKey); const z = this.snapped(this.beatOf(ev.clientX), ev.shiftKey); if (Math.abs(z - a) < 0.5) return; next = { on: true, at: Math.min(a, z), len: Math.abs(z - a) }; player.loop = next; this.renderLoop(); }, done: () => { player.loop = before; if (next) player.setLoop(next); else player.seek(this.aim(b0, e.altKey)); }, giveUp: () => { player.loop = before; this.renderLoop(); } });
  }

  // ---- menus

  actionItems(row, beat) { const at = snap(this.session.p, beat, Math.min(this.unit === 'block' ? 4 : this.unit || 1, 4)); return ACTION_TYPES.map((type) => ({ label: ACTION_NAME[type], hint: ACTION_HELP[type], icon: ACTION_ICON[type], action: () => this.addAction(type, this.lanesFor(row), at) })); }
  /** At the place, but a silence or a roll goes right before the line, where it belongs. */
  addAction(type, lanes, at) { const made = this.session.edit(lanes.map((lane) => ({ do: 'addAction', type, lane, at })), tx`Add: ${ACTION_NAME[type]}`); if (made) this.session.select({ actions: made }); return made; }
  menu(e) {
    e.preventDefault(); const rowEl = e.target.closest('.tl-row'); if (!rowEl) return; const row = this.rows.find((r) => r.id === rowEl.dataset.row); const beat = this.beatOf(e.clientX); const { session, player } = this; const { p } = session;
    if (e.target.closest('.tl-rhead')) { if (row.t) this.dispatchEvent(new CustomEvent('source', { detail: { ref: row.t.ref, x: e.clientX, y: e.clientY } })); return; }
    const act = e.target.closest('.act'); const clip = e.target.closest('.clip');
    if (act) {
      const ids = act.dataset.acts.split(' '); if (!ids.some((x) => session.sel.actions.has(x))) session.select({ actions: ids }); const all = [...session.sel.actions]; const a = p.actions.find((x) => x.id === ids[0]);
      contextMenu(e.clientX, e.clientY, [choices(a.type).length ? { label: tx('Value'), icon: 'sweep', submenu: choices(a.type).map((v) => ({ label: valueName(a.type, v), checked: a.value === v, action: () => session.edit({ do: 'setAction', ids, value: v }, tx`Change: ${ACTION_NAME[a.type]}`) })) } : null, { label: tx('Length'), icon: 'fit', submenu: [0.5, 1, 2, 4, 8, 16, 32].map((len) => ({ label: lengthName(len), checked: a.len === len, action: () => session.edit({ do: 'setAction', ids: all, len }, tx`Length: ${ACTION_NAME[a.type]}`) })) }, { label: tx('Change to'), icon: 'transfer', submenu: ACTION_TYPES.map((type) => ({ label: ACTION_NAME[type], icon: ACTION_ICON[type], checked: a.type === type, action: () => session.edit({ do: 'setAction', ids, type }, tx`Change: ${ACTION_NAME[type]}`) })) }, '-', { label: tx('Hear it'), icon: 'play', action: () => player.play(Math.max(0, a.at - 4)) }, { label: tx('Delete'), icon: 'trash', action: () => this.dispatchEvent(new Event('delete')) }]); return;
    }
    const here = { label: tx('Action here'), icon: 'fx', submenu: this.actionItems(row, beat) };
    if (clip) {
      const ids = clip.dataset.ids.split(' '); if (!ids.some((x) => session.sel.clips.has(x))) session.select({ clips: ids }); const all = [...session.sel.clips]; const list = p.clips.filter((c) => all.includes(c.id)); const c = p.clips.find((x) => x.id === ids[0]); const cut = snap(p, beat, Math.min(this.unit === 'block' ? 1 : this.unit || 1, 4)); const pitched = list.some((x) => x.part !== 'drums'); const notDrums = list.filter((x) => x.part !== 'drums').map((x) => x.id); const muted = list.every((x) => x.mute); const cutIds = list.filter((x) => cut > x.at && cut < endOf(x)).map((x) => x.id);
      contextMenu(e.clientX, e.clientY, [
        { label: tx`Split at ${place(cut)}`, icon: 'split', disabled: !cutIds.length, action: () => session.edit({ do: 'splitClips', ids: cutIds, at: cut }, tx('Split')) }, { label: tx('Duplicate'), icon: 'copy', action: () => this.dispatchEvent(new Event('duplicate')) }, { label: tx('Delete'), icon: 'trash', action: () => this.dispatchEvent(new Event('delete')) }, '-', here,
        { label: tx('Level'), icon: 'volume', submenu: [6, 3, 0, -3, -6, -9, -12, -18].map((g) => ({ label: `${g > 0 ? '+' : ''}${g} dB`, checked: c.gain === g, action: () => session.edit({ do: 'setClips', ids: all, gain: g }, tx('Level')) })) }, pitched ? { label: tx('Key'), icon: 'note', submenu: [4, 3, 2, 1, 0, -1, -2, -3, -4].map((n) => ({ label: n ? tx`${n > 0 ? '+' : ''}${n} semitones` : tx('As recorded'), checked: list.find((x) => x.part !== 'drums').pitch === n, action: () => session.edit({ do: 'setClips', ids: notDrums, pitch: n }, tx('Key')) })) } : null,
        { label: tx('Fade in'), icon: 'fade', submenu: [0, 1, 4, 8, 16, 32].map((n) => ({ label: n ? lengthName(n) : tx('None'), checked: c.fadeIn === n, action: () => session.edit({ do: 'setClips', ids: all, fadeIn: n }, tx('Fade in')) })) }, { label: tx('Fade out'), icon: 'fade', submenu: [0, 1, 4, 8, 16, 32].map((n) => ({ label: n ? lengthName(n) : tx('None'), checked: c.fadeOut === n, action: () => session.edit({ do: 'setClips', ids: all, fadeOut: n }, tx('Fade out')) })) },
        { label: muted ? tx('Unmute') : tx('Mute'), icon: 'mute', action: () => session.edit({ do: 'setClips', ids: all, mute: !muted }, muted ? tx('Unmute') : tx('Mute')) }, list.length > 1 || c.group ? { label: list.some((x) => x.group) ? tx('Separate the parts') : tx('Keep together'), icon: 'link', action: () => session.edit({ do: 'setClips', ids: all, together: !list.some((x) => x.group) }, tx('Group')) } : null, '-',
        { label: tx('Play from here'), icon: 'play', action: () => player.play(this.aim(beat)) }, { label: tx('Loop it'), icon: 'loop', action: () => { const a = Math.min(...list.map((x) => x.at)); player.setLoop({ on: true, at: a, len: Math.max(...list.map(endOf)) - a }); player.play(a); } },
      ]); return;
    }
    const lines = blockLines(p, Math.max(this.total, beat) + 32); const a = lines.filter((x) => x <= beat).at(-1) ?? 0; const z = Math.min(lines.find((x) => x > beat) ?? a + 32, a + 32);
    contextMenu(e.clientX, e.clientY, [here, row.kind === 'lane' ? { label: tx('Place a phrase here'), icon: 'plus', submenu: this.phraseItems(row, this.snapped(beat)) } : null, '-', { label: tx('Play from here'), icon: 'play', action: () => player.play(this.aim(beat)) }, { label: tx('Mark here'), icon: 'flag', action: () => this.addMark(this.snapped(beat)) }, '-', { label: tx`Insert ${lengthName(z - a)} at ${place(a)}`, icon: 'plus', action: () => session.edit({ do: 'insertTime', at: a, len: z - a }, tx('Insert time')) }, { label: tx`Remove ${lengthName(z - a)} from ${place(a)}`, icon: 'trash', action: () => session.edit({ do: 'deleteTime', at: a, len: z - a }, tx('Remove time')) }]);
  }
  phraseItems(row, at) {
    const { t } = row; const time = (b) => { const s = Math.max(0, toBeatgrid(t.grid).timeOf(b)); return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`; }; const add = (part, from, len) => this.session.placePhrase(t.ref, part, from, len, at);
    if (row.name === 'vocals') { const l = [...takes(t, 32).slice(0, 7), ...takes(t, 64).slice(0, 3).map((x) => ({ ...x, long: true }))]; return l.length ? l.map((x) => ({ label: tx`Voice at ${time(x.from)}, ${lengthName(x.long ? 64 : 32)}`, action: () => add('vocals', x.from, x.long ? 64 : 32) })) : [{ label: tx('Nobody sings long enough'), disabled: true }]; }
    return sectionsOf(t).map((s) => ({ label: `${BLOCK_NAME[s.what]} · ${time(s.at)} · ${lengthName(s.end - s.at)}`, action: () => add(row.name, s.at, s.end - s.at) }));
  }
  rulerMenu(e) {
    e.preventDefault(); const markEl = e.target.closest('.tl-mark'); const { session, player } = this; const beat = this.snapped(this.beatOf(e.clientX));
    if (markEl) { const m = session.p.marks.find((x) => x.id === markEl.dataset.mark); const next = session.p.marks.find((x) => x.at > m.at)?.at ?? lengthOf(session.p); contextMenu(e.clientX, e.clientY, [{ label: tx('Rename…'), icon: 'tag', action: () => this.renameMark(m) }, { label: tx('Loop up to the next mark'), icon: 'loop', disabled: next <= m.at, action: () => { player.setLoop({ on: true, at: m.at, len: next - m.at }); player.play(m.at); } }, { label: tx('Delete'), icon: 'trash', action: () => session.edit({ do: 'deleteMark', id: m.id }, tx('Delete the mark')) }]); return; }
    contextMenu(e.clientX, e.clientY, [{ label: tx`Mark at ${place(beat)}`, icon: 'flag', action: () => this.addMark(beat) }, player.loop ? { label: tx('No loop'), icon: 'loop', action: () => player.setLoop(null) } : null]);
  }
  async addMark(at) { const name = await promptText(tx('Name of the mark (a cue point in Reboxed)'), tx`Mark ${this.session.p.marks.length + 1}`); if (name) this.session.edit({ do: 'setMark', at, name }, tx('Add a mark')); }
  async renameMark(m) { const name = await promptText(tx('Name of the mark (a cue point in Reboxed)'), m.name); if (name) this.session.edit({ do: 'setMark', id: m.id, name }, tx('Rename the mark')); }

  // ---- things carried from elsewhere

  /** Shows where something `len` beats long would land. fits(row) → may it go there? Returns {row, beat} or null. */
  land(x, y, len, fits, unit = null) { const s = this.spot(x, y); if (!s || !fits(s.row)) { this.guide.hidden = true; return null; } const beat = unit === null ? this.snapped(s.beat) : snap(this.session.p, s.beat, unit); Object.assign(this.guide.style, { transform: `translate(${beat * this.ppb - this.sx}px, ${s.row.y}px)`, width: `${Math.max(3, len * this.ppb)}px`, height: `${s.row.h}px` }); this.guide.hidden = false; return { row: s.row, beat }; }
  unland() { this.guide.hidden = true; }
}
