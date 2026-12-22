// Under the top bar: play, where it is, tempo and key, the level, the actions to take and drop on the
// timeline, what things snap to.
import { ACTION_TYPES } from '../../shared/actions.js';
import { tx } from '../../shared/i18n.js';
import { toCamelot, toMusical } from '../../shared/keys.js';
import { snap } from '../../shared/project.js';
import { contextMenu, fmtTime, h, put } from './dom.js';
import { carry } from './drag.js';
import { icon } from './icons.js';
import { ACTION_HELP, ACTION_ICON, ACTION_NAME, keyHue, place } from './names.js';
import { ACTIONS } from '../../shared/actions.js';

export const SNAPS = [[0, tx('Free')], [0.25, tx('1/4 beat')], [1, tx('Beat')], [4, tx('Bar')], [8, tx('2 bars')], ['block', tx('Block (32 beats)')]];
export const KEYS = Array.from({ length: 24 }, (_, i) => { const mode = i < 12 ? 'minor' : 'major'; const k = { tonic: i % 12, mode }; return { code: toCamelot(k), name: toMusical(k) }; }).sort((a, b) => Number.parseInt(a.code, 10) - Number.parseInt(b.code, 10) || (a.code < b.code ? -1 : 1));

export class Transport {
  constructor({ session, player, timeline, settings }) {
    Object.assign(this, { session, player, timeline, settings }); const { p } = session;
    this.playBtn = h('button.transport.play', { type: 'button', title: tx('Play / stop (space)'), onclick: () => this.toggle() }, icon('play')); this.loopBtn = h('button.tb', { type: 'button', title: tx('Loop (L): drag on the ruler to choose where'), onclick: () => this.toggleLoop() }, icon('loop'));
    this.pos = h('b.t-pos', {}, '1.1'); this.time = h('span.t-time'); this.bpm = h('input.t-bpm', { type: 'number', min: 40, max: 300, step: 0.01, value: p.bpm, title: tx('Tempo of the mashup: every track follows it, without changing key') });
    this.bpm.onchange = () => { const v = Number(this.bpm.value); if (v >= 40 && v <= 300) session.edit({ do: 'setTempo', bpm: Math.round(v * 100) / 100 }, tx('Tempo')); else this.render(); this.bpm.blur(); }; this.bpm.onkeydown = (e) => { e.stopPropagation(); if (e.key === 'Enter') this.bpm.blur(); if (e.key === 'Escape') { this.render(); this.bpm.blur(); } };
    this.key = h('button.t-key', { type: 'button', title: tx('Key of the mashup: the other tracks are brought to it'), onclick: (e) => this.keyMenu(e) }); this.peak = h('i.m-peak'); this.rms = h('i.m-rms'); this.held = h('i.m-held', { title: tx('The limiter holds the loudest moments back') }); this.volume = h('input.fader', { type: 'range', min: 0, max: 1.2, step: 0.01, value: settings.volume, title: tx('Listening volume (it changes nothing in the MP3)') });
    this.volume.oninput = () => { settings.volume = Number(this.volume.value); player.setVolume(settings.volume ** 2); settings.save(); }; this.volume.onchange = () => this.volume.blur(); player.setVolume(settings.volume ** 2);
    this.snap = h('select.t-snap', { title: tx('What clips and marks stick to when they are moved (Shift: free)') }, SNAPS.map(([v, l]) => h('option', { value: String(v), selected: String(settings.snap) === String(v) }, l))); this.snap.onchange = () => { settings.snap = this.snap.value === 'block' ? 'block' : Number(this.snap.value); settings.save(); this.snap.blur(); };
    const chip = (type) => { const el = h(`button.pal.k-${ACTIONS[type].kind}`, { type: 'button', dataset: { type }, title: `${ACTION_NAME[type]}\n${ACTION_HELP[type]}\n${tx('Drag it onto a lane, or click: it goes where the playhead is')}` }, icon(ACTION_ICON[type]), h('span', {}, ACTION_NAME[type])); el.onpointerdown = (e) => carry(e, { label: [icon(ACTION_ICON[type]), ` ${ACTION_NAME[type]}`], over: (x, y) => !!timeline.land(x, y, ACTIONS[type].len, () => true, this.unit), drop: (x, y) => { const to = timeline.land(x, y, ACTIONS[type].len, () => true, this.unit); timeline.unland(); if (to) timeline.addAction(type, timeline.lanesFor(to.row), to.beat); }, away: () => timeline.unland(), click: () => this.add(type) }); return el; };
    this.palette = h('div.palette', {}, ACTION_TYPES.map(chip));
    this.el = h('section.tbar', {}, h('div.t-play', {}, h('button.tb', { type: 'button', title: tx('To the start (Home)'), onclick: () => { player.seek(0); timeline.show(0); } }, icon('start')), this.playBtn, this.loopBtn), h('div.t-where', {}, this.pos, this.time), h('label.t-box', {}, h('small', {}, 'BPM'), this.bpm), h('div.t-box', {}, h('small', {}, tx('KEY')), this.key), h('div.t-level', {}, h('div.meter', {}, this.rms, this.peak, this.held), h('div.t-vol', {}, icon('volume'), this.volume)), this.palette, h('label.t-snapbox', {}, icon('magnet'), this.snap));
    session.addEventListener('change', () => this.render()); player.addEventListener('state', () => this.render()); this.render();
  }
  /** An action never needs more than a beat of precision by hand, whatever the clips stick to. */
  get unit() { const s = this.settings.snap; return s === 'block' || s > 1 ? 1 : s; }
  toggle() { const { player } = this; if (player.playing || player.preparing) player.stop(); else player.play(); }
  toggleLoop() { const { player, session } = this; const l = player.loop; if (l) { player.setLoop({ ...l, on: !l.on }); return; } const { clips } = session.chosen(); if (clips.length) { const a = Math.min(...clips.map((c) => c.at)); player.setLoop({ on: true, at: a, len: Math.max(...clips.map((c) => c.at + c.len)) - a }); return; } const at = snap(session.p, player.beat, 'block'); const a = at > player.beat + 0.01 ? Math.max(0, at - 32) : at; player.setLoop({ on: true, at: a, len: 32 }); }
  /** One click on an action: where the playhead is, on what is selected. */
  add(type) { const { session, player, timeline } = this; if (!session.p.clips.length) { session.tell(tx('Put something on the timeline first')); return; } const at = snap(session.p, Math.max(0, player.beat), this.unit || 0.25); timeline.addAction(type, session.lanesPicked(), at); timeline.show(at); }
  keyMenu(e) { const { session } = this; const r = e.currentTarget.getBoundingClientRect(); if (!session.p.tracks.length) return; const own = new Map(session.p.tracks.filter((t) => t.key).map((t) => [t.key, t.ref])); contextMenu(r.left, r.bottom + 4, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((n) => ({ label: `${n}`, submenu: KEYS.filter((k) => Number.parseInt(k.code, 10) === n).map((k) => ({ label: `${k.code} · ${k.name}${own.has(k.code) ? ` · ${tx`track ${own.get(k.code)}`}` : ''}`, checked: session.p.key === k.code, action: () => session.edit({ do: 'setKey', key: k.code }, tx('Key')) })) }))); }

  render() {
    const { session, player } = this; const { p } = session; if (document.activeElement !== this.bpm) this.bpm.value = p.bpm; put(this.key, p.key || '–'); this.key.style.setProperty('--key-c', keyHue(p.key) ?? 'var(--dim)'); const on = player.playing || player.preparing; this.playBtn.classList.toggle('on', player.playing); this.playBtn.classList.toggle('wait', player.preparing); if (this.shown !== on) { this.shown = on; this.playBtn.firstChild.replaceWith(icon(on ? 'stop' : 'play')); } this.loopBtn.classList.toggle('on', !!player.loop?.on); this.playBtn.disabled = !p.clips.length; this.frame(true);
  }
  frame(force = false) {
    const { player, session } = this; if (!player.playing && !force && !this.lit) return; const b = player.beat; put(this.pos, place(Math.floor(b + 1e-6))); const spb = 60 / session.p.bpm; put(this.time, `${fmtTime(b * spb)} / ${session.time}`);
    const l = player.level(); const y = (x) => Math.max(0, Math.min(1, 1 + (20 * Math.log10(Math.max(1e-5, x))) / 48)); const pk = Math.max(y(l.peak), (this.fall ?? 0) - 0.02); this.fall = pk; const r = y(l.rms); this.lit = player.playing || pk > 0.001; const set = (el, v) => { const t = `scaleX(${v.toFixed(3)})`; if (el.t !== t) { el.t = t; el.style.transform = t; } }; set(this.peak, pk); set(this.rms, r); const held = l.held > 1.5 ? '1' : '0'; if (this.held.o !== held) { this.held.o = held; this.held.style.opacity = held; }
  }
}
