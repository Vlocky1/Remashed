// The panel on the right: what is selected and everything that can be changed about it. Nothing selected:
// the mashup itself, its ideas and the assistant.
import { ACTION_TYPES } from '../../shared/actions.js';
import { toBeatgrid } from '../../shared/beatgrid.js';
import { errText, tx } from '../../shared/i18n.js';
import { endOf, lengthOf, MASTER, partsOf, snap, trackOf } from '../../shared/project.js';
import { ideasFor, sectionsOf, takes } from '../../shared/propose.js';
import { tempoChange } from '../../shared/remash.js';
import { fmtTime, h, put } from './dom.js';
import { carry } from './drag.js';
import { icon } from './icons.js';
import { ACTION_HELP, ACTION_ICON, ACTION_NAME, BLOCK_COLOR, BLOCK_NAME, choices, keyPill, lengthName, PART_COLOR, PART_ICON, PART_NAME, place, REF_COLOR, valueName } from './names.js';

const db = (v) => `${v > 0 ? '+' : ''}${Math.round(v * 10) / 10} dB`; const st = (v) => `${v > 0 ? '+' : ''}${Math.round(v * 100) / 100} st`; const clock = (s) => fmtTime(Math.max(0, s));

export class Inspector {
  constructor({ session, player, timeline, preview, run }) {
    Object.assign(this, { session, player, timeline, preview, run }); this.body = h('div.insp-body'); this.el = h('aside.insp', {}, this.body); this.binds = []; this.assistant = this.makeAssistant();
    for (const n of ['change', 'select', 'idea']) session.addEventListener(n, () => this.render()); preview.addEventListener('change', () => this.plays()); this.render();
  }

  // ---- pieces

  bind(fn) { this.binds.push(fn); }
  group(title, ...rows) { return h('section.ig', {}, title ? h('h4', {}, title) : null, ...rows.filter(Boolean)); }
  slide({ label, min, max, step = 1, reset = 0, get, set, fmt, title }) {
    const input = h('input.fader', { type: 'range', min, max, step }); const val = h('span.iv'); input.oninput = () => set(Number(input.value)); input.onchange = () => input.blur(); input.ondblclick = () => set(reset); this.bind(() => { const v = get(); if (document.activeElement !== input || Number(input.value) !== v) input.value = v; put(val, fmt(v)); }); return h('label.ir.slide', { title: title ?? tx('Double click: back to normal') }, h('span', {}, label), input, val);
  }
  line(label, get) { const v = h('span.iv.wide'); this.bind(() => put(v, get())); return h('div.ir', {}, h('span', {}, label), v); }
  pick(label, options, get, set) { const el = h('div.chips', {}, options.map(([v, l, title]) => h('button.chip', { type: 'button', title: title ?? '', dataset: { v: String(v) }, onclick: () => set(v) }, l))); this.bind(() => { const now = String(get()); for (const b of el.children) b.classList.toggle('on', b.dataset.v === now); }); return h('div.ir.pick', {}, label ? h('span', {}, label) : null, el); }
  tools(...l) { return h('div.itools', {}, l.filter(Boolean).map(([name, label, fn, cls = '']) => h(`button.dbtn${cls}`, { type: 'button', onclick: fn }, icon(name), h('span', {}, label)))); }

  render() {
    const { sel, p } = this.session; const kind = sel.clips.size ? 'clips' : sel.actions.size ? 'actions' : sel.source ? 'source' : 'project'; const t = sel.source ? trackOf(p, sel.source) : null; const acts = kind === 'actions' ? this.session.chosen().actions : null;
    const sig = kind === 'clips' ? ['clips', ...sel.clips, ...sel.actions].join() : kind === 'actions' ? ['actions', ...sel.actions, ...new Set(acts.map((a) => a.type)), p.tracks.length].join() : kind === 'source' ? ['source', t.ref, t.id, t.grid.firstBeat.toFixed(4), t.blocks.length, this.session.missing.has(t.ref)].join() : ['project', ...p.tracks.map((x) => `${x.id}${x.key}${x.bpm}`)].join();
    if (sig !== this.sig) { this.sig = sig; this.binds = []; this.body.replaceChildren(...this[kind]().filter(Boolean)); this.body.scrollTop = 0; } for (const b of this.binds) b(); this.plays();
  }
  plays() { for (const b of this.body.querySelectorAll('[data-hear]')) { const on = this.preview.key === b.dataset.hear; if (b.on !== on) { b.on = on; b.classList.toggle('on', on); b.replaceChildren(icon(on ? 'stop' : 'play')); } } }

  // ---- the mashup

  project() {
    const { session } = this; const { p } = session; const field = (k, label) => { const el = h('input.text', { type: 'text', maxLength: 200, spellcheck: false }); el.onchange = () => session.edit({ do: 'setAbout', [k]: el.value }, tx('Title and artist')); el.onkeydown = (e) => { e.stopPropagation(); if (e.key === 'Enter' || e.key === 'Escape') { if (e.key === 'Escape') el.value = session.p.about[k]; el.blur(); } }; this.bind(() => { el.placeholder = session.about()[k]; if (document.activeElement !== el) el.value = session.p.about[k]; }); return h('label.ir', {}, h('span', {}, label), el); };
    const ideas = ideasFor(p); const withBpm = p.tracks.filter((t, i, l) => l.findIndex((x) => Math.abs(x.bpm - t.bpm) < 0.05) === i); const withKey = p.tracks.filter((t, i, l) => t.key && l.findIndex((x) => x.key === t.key) === i);
    return [
      p.tracks.length ? this.group(tx('Mashup'), field('title', tx('Title')), field('artist', tx('Artist')), field('genre', tx('Genre')), this.line(tx('Length'), () => { const n = lengthOf(session.p); return n ? tx`${clock((n * 60) / session.p.bpm)} · ${Math.ceil(n / 4)} bars` : '–'; })) : this.group(null, h('p.hint', {}, tx('Double click a track below: its music becomes the base. The next one gives its voice.'))),
      ideas.length ? this.group(tx('Arrangement'), h('p.hint', {}, tx('Remashed places everything by itself; what you moved comes back with Undo.')), this.pick(null, ideas.map((x) => [x, session.ideaName(x)]), () => session.idea?.name ?? '', (x) => session.propose({ idea: x, turn: session.idea?.name === x ? session.idea.turn + 1 : 0, base: x === 'swap' ? null : session.idea?.base ?? null }))) : null,
      p.tracks.length ? this.assistant : null,
      withBpm.length > 1 || withKey.length > 1 ? this.group(tx('Tempo and key'), withBpm.length > 1 ? this.pick(tx('Tempo'), withBpm.map((t) => [Math.round(t.bpm * 100) / 100, `${t.ref} · ${Math.round(t.bpm * 10) / 10}`, tx`The tempo of ${t.title}`]), () => Math.round(session.p.bpm * 100) / 100, (v) => session.edit({ do: 'setTempo', bpm: v }, tx('Tempo'))) : null, withKey.length > 1 ? this.pick(tx('Key'), withKey.map((t) => [t.key, `${t.ref} · ${t.key}`, tx`The key of ${t.title}`]), () => session.p.key, (v) => session.edit({ do: 'setKey', key: v }, tx('Key'))) : null) : null,
    ];
  }

  /** ✦ What the user wants in their own words. Its text stays while the panel changes. */
  makeAssistant() {
    const { session, run } = this; const text = h('textarea.text', { rows: 3, maxLength: 1500, spellcheck: false, placeholder: tx('Example: put the voice on the second drop too, and cut the bass 4 beats before it') }); const say = h('p.ai-say', { hidden: true }); const go = h('button.dbtn.ai-btn', { type: 'button' }, icon('sparkle'), h('span', {}, tx('Do it'))); const none = h('p.hint.ai-none', { hidden: true }, tx('With a free Gemini key, say what you want in your own words and it is done on the timeline.'), ' ', h('button.link', { type: 'button', onclick: () => run.settings('ai') }, tx('Add the key'))); const box = h('div.ai-box', {}, text, go);
    const ask = async () => { const wish = text.value.trim(); if (!wish || go.disabled) return; go.disabled = true; say.hidden = false; say.className = 'ai-say wait'; say.textContent = tx('The AI is thinking…'); try { const r = await session.assist(wish); say.className = 'ai-say'; say.textContent = [r.say || (r.done ? tx('Done.') : tx('Nothing was changed.')), r.errors.length ? tx`(${r.errors.length} of its changes made no sense and were left out)` : ''].filter(Boolean).join(' '); if (r.done) text.value = ''; } catch (err) { say.className = 'ai-say bad'; say.textContent = errText(err); } go.disabled = false; };
    go.onclick = ask; text.onkeydown = (e) => { e.stopPropagation(); if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask(); } if (e.key === 'Escape') text.blur(); };
    this.checkAi = async () => { const s = await window.rm.ai.status().catch(() => null); const ok = !!s?.hasKey; none.hidden = ok; box.hidden = !ok; }; this.checkAi(); return h('section.ig.ai', {}, h('h4', {}, tx('Assistant')), none, box, say);
  }

  // ---- clips

  clips() {
    const { session, player } = this; const ids = [...session.sel.clips]; const get = () => session.chosen().clips; const one = () => get()[0]; const set = (o, label, merge) => session.edit({ do: 'setClips', ids, ...o }, label, { merge: merge && `${merge} ${ids.join()}` }); const { p } = session; const list = get(); const [c] = list; const parts = [...new Set(list.map((x) => x.part))]; const refs = [...new Set(list.map((x) => x.track))]; const t = trackOf(p, c.track); const loud = list.filter((x) => x.part !== 'drums');
    const head = h('div.ihead', { style: { '--ref': refs.length === 1 ? REF_COLOR[c.track] : 'var(--dim)' } }, h('div.iparts', {}, parts.map((x) => h('span.ipart', { style: { '--part': PART_COLOR[x] }, title: PART_NAME[x] }, icon(PART_ICON[x])))), h('div', {}, h('b', {}, parts.length === 1 ? PART_NAME[parts[0]] : parts.length === 3 && !parts.includes('vocals') ? PART_NAME.music : tx`${list.length} clips`), h('small', {}, refs.length === 1 ? `${t.ref} · ${t.title}` : refs.join(' + '))));
    const pitch = loud.length ? this.slide({ label: tx('Key'), min: -6, max: 6, get: () => get().find((x) => x.part !== 'drums')?.pitch ?? 0, set: (v) => session.edit({ do: 'setClips', ids: loud.map((x) => x.id), pitch: v }, tx('Key'), { merge: `pitch ${ids.join()}` }), fmt: st, title: tx('In semitones, on top of the recording. Never the drums.') }) : null; const most = Math.min(64, Math.max(...list.map((x) => x.len)));
    return [head,
      this.group(null, this.line(tx('Starts at'), () => { const x = one(); return x ? `${place(x.at)} · ${clock((x.at * 60) / session.p.bpm)}` : ''; }), this.line(tx('Length'), () => (one() ? lengthName(one().len) : '')), refs.length === 1 && list.every((x) => x.from === c.from) ? this.line(tx('In the track'), () => { const x = one(); return x ? clock(toBeatgrid(trackOf(session.p, x.track).grid).timeOf(x.from)) : ''; }) : null),
      this.group(tx('Sound'), this.slide({ label: tx('Level'), min: -24, max: 12, step: 0.5, get: () => one()?.gain ?? 0, set: (v) => set({ gain: v }, tx('Level'), 'gain'), fmt: db }), pitch, this.slide({ label: tx('Fade in'), min: 0, max: most, step: 0.5, get: () => one()?.fadeIn ?? 0, set: (v) => set({ fadeIn: v }, tx('Fade in'), 'in'), fmt: (v) => (v ? lengthName(v) : '–') }), this.slide({ label: tx('Fade out'), min: 0, max: most, step: 0.5, get: () => one()?.fadeOut ?? 0, set: (v) => set({ fadeOut: v }, tx('Fade out'), 'out'), fmt: (v) => (v ? lengthName(v) : '–') })),
      this.group(null, this.tools(['split', tx('Split (S)'), () => session.split(this.cut())], ['copy', tx('Duplicate'), () => session.duplicate()], ['mute', tx('Mute (M)'), () => session.toggleMute()], ['loop', tx('Loop it'), () => { const l = get(); const a = Math.min(...l.map((x) => x.at)); player.setLoop({ on: true, at: a, len: Math.max(...l.map(endOf)) - a }); player.play(a); }], list.length > 1 ? ['link', list.some((x) => x.group) ? tx('Separate') : tx('Keep together'), () => { session.edit({ do: 'setClips', ids, together: !get().some((x) => x.group) }, tx('Group')); this.sig = ''; this.render(); }] : null, ['trash', tx('Delete'), () => session.remove()])),
      h('p.hint.itip', {}, tx('Alt + drag moves the sound inside the clip. Ctrl + drag copies it.')),
    ];
  }
  /** Where a cut goes: the playhead, on a beat. */
  cut() { return snap(this.session.p, this.player.beat, Math.min(this.timeline.unit === 'block' ? 1 : this.timeline.unit || 0.25, 1)); }

  // ---- actions

  actions() {
    const { session, player } = this; const ids = [...session.sel.actions]; const get = () => session.chosen().actions; const [a] = get(); const types = [...new Set(get().map((x) => x.type))]; const same = types.length === 1; const set = (o, label) => session.edit({ do: 'setAction', ids, ...o }, label); const name = ACTION_NAME[a.type];
    const values = same ? choices(a.type) : []; const where = h('select', {}, h('option', { value: MASTER }, tx('Everything (master)')), session.p.tracks.map((t) => [h('option', { value: t.ref }, tx`${t.ref} · whole track`), ...partsOf(t).filter((x) => x !== 'full' || !t.stems).map((x) => h('option', { value: `${t.ref}:${x}` }, `${t.ref} · ${PART_NAME[x]}`))])); where.onchange = () => { set({ lane: where.value }, tx`Move: ${name}`); where.blur(); }; this.bind(() => { const x = get()[0]; if (x) where.value = x.lane; });
    return [
      h('div.ihead', { style: { '--ref': 'var(--accent)' } }, h('div.iparts', {}, h('span.ipart', { style: { '--part': 'var(--accent-2)' } }, icon(same ? ACTION_ICON[a.type] : 'fx'))), h('div', {}, h('b', {}, same ? name : tx`${ids.length} actions`), h('small', {}, same ? ACTION_HELP[a.type] : ''))),
      this.group(null, this.line(tx('Starts at'), () => { const x = get()[0]; return x ? `${place(x.at)} · ${clock((x.at * 60) / session.p.bpm)}` : ''; }), ids.length === 1 ? h('label.ir', {}, h('span', {}, tx('On')), where) : null),
      values.length ? this.group(null, this.pick(tx('Value'), values.map((v) => [v, valueName(a.type, v)]), () => get()[0]?.value, (v) => set({ value: v }, tx`Change: ${name}`))) : null,
      this.group(null, this.pick(tx('Length'), [0.5, 1, 2, 4, 8, 16, 32].map((v) => [v, lengthName(v)]), () => get()[0]?.len, (v) => set({ len: v }, tx`Length: ${name}`))),
      same ? this.group(tx('Change to'), h('div.chips.kinds', {}, ACTION_TYPES.map((type) => h(`button.chip${type === a.type ? '.on' : ''}`, { type: 'button', title: ACTION_HELP[type], onclick: () => set({ type }, tx`Change: ${ACTION_NAME[type]}`) }, ACTION_NAME[type])))) : null,
      this.group(null, this.tools(['play', tx('Hear it'), () => player.play(Math.max(0, Math.min(...get().map((x) => x.at)) - 4))], ['copy', tx('Duplicate'), () => session.duplicate()], ['trash', tx('Delete'), () => session.remove()])),
    ];
  }

  // ---- a source

  source() {
    const { session, preview, timeline, player } = this; const ref = session.sel.source; const get = () => trackOf(session.p, ref); const t = get(); const g = toBeatgrid(t.grid); const set = (o, label, merge) => session.edit({ do: 'setTrack', ref, ...o }, label, { merge: merge && `${merge} ${ref}` }); const missing = session.missing.has(ref); const change = tempoChange(t.bpm, session.p.bpm); const spb = 60 / t.grid.bpm;
    const row = ({ part, from, len, label, color, bar }) => {
      const key = `${t.id}|${part}|${from}`; const at = () => { const u = timeline.unit; return snap(session.p, player.beat, u === 'block' ? 'block' : Math.max(4, u)); }; const el = h('div.phrase', { title: tx('Drag it onto the timeline, or +: at the playhead') }, h('button.icon.hear', { type: 'button', dataset: { hear: key }, title: tx('Listen'), onclick: () => preview.toggle(key, t.id, part === 'vocals' ? 'vocals' : null, g.timeOf(from), len * spb) }, icon('play')), h('i.pc', { style: { background: color } }), h('span.pt', {}, clock(g.timeOf(from))), h('span.pn', {}, label), bar === undefined ? null : h('span.pcov', { title: tx`${Math.round(bar * 100)} % sung` }, h('i', { style: { width: `${Math.round(bar * 100)}%` } })), h('span.pl', {}, lengthName(len)), h('button.icon.add', { type: 'button', title: tx('Place it at the playhead'), onclick: () => { session.placePhrase(ref, part, from, len, at()); } }, icon('plus')));
      const fits = (r) => r.kind === 'lane' || r.kind === 'src'; el.onpointerdown = (e) => { if (!e.target.closest('button')) carry(e, { label: [icon(PART_ICON[part] ?? 'wave'), ` ${label} · ${lengthName(len)}`], over: (x, y) => !!timeline.land(x, y, len, fits), drop: (x, y) => { const to = timeline.land(x, y, len, fits); timeline.unland(); if (to) session.placePhrase(ref, part, from, len, to.beat); }, away: () => timeline.unland() }); }; return el;
    };
    const voice = t.stems ? takes(t, 32).filter((x, i, l) => l.findIndex((y) => Math.abs(y.from - x.from) < 24) === i).slice(0, 14).sort((a, b) => a.from - b.from) : []; const cov = (from) => Math.min(1, t.sung.reduce((s, [x, y]) => s + Math.max(0, Math.min(from + 32, y) - Math.max(from, x)), 0) / 32);
    return [
      h('div.ihead', { style: { '--ref': REF_COLOR[ref] } }, h('b.ref', {}, ref), h('div', {}, h('b', {}, t.title), h('small', {}, t.artist || '–'))), missing ? h('p.warnline', {}, icon('warn'), ' ', tx('Not in the collection any more: silent')) : null,
      this.group(null, h('div.ir', {}, h('span', {}, tx('Recorded at')), h('span.iv.wide', {}, `${Math.round(t.bpm * 100) / 100} BPM `, keyPill(t.key))), this.line(tx('Played'), () => { const x = get(); if (!x) return ''; return [change ? tx`tempo ${change > 0 ? '+' : ''}${change} %` : tx('same tempo'), x.pitch ? tx`${x.pitch > 0 ? '+' : ''}${x.pitch} semitones` : tx('same key')].join(' · '); })),
      this.group(tx('Adjust'), this.slide({ label: tx('Level'), min: -18, max: 12, step: 0.5, reset: t.trim, get: () => get()?.trim ?? 0, set: (v) => set({ trim: v }, tx('Level'), 'trim'), fmt: db }), this.slide({ label: tx('Key'), min: -6, max: 6, get: () => get()?.pitch ?? 0, set: (v) => set({ pitch: v }, tx('Key'), 'pitch'), fmt: st }),
        h('div.ir.step', { title: tx('When its kicks do not fall exactly on the others: earlier or later') }, h('span', {}, tx('Timing')), h('div.seg', {}, [[-5, '−5 ms'], [-1, '−1'], [1, '+1'], [5, '+5 ms']].map(([n, l]) => h('button.dbtn.small', { type: 'button', onclick: () => set({ nudge: n }, tx('Timing'), 'nudge') }, l)))),
        h('div.ir.step', { title: tx('When the first beat of its bars is wrong') }, h('span', {}, tx('Bars')), h('div.seg', {}, [[-1, tx('−1 beat')], [1, tx('+1 beat')]].map(([n, l]) => h('button.dbtn.small', { type: 'button', onclick: () => set({ bar: n }, tx('Bars')) }, l))))),
      voice.length ? this.group(tx('Its voice'), h('div.phrases', {}, voice.map((x) => row({ part: 'vocals', from: x.from, len: 32, label: tx('Voice'), color: PART_COLOR.vocals, bar: cov(x.from) })))) : null,
      this.group(t.stems ? tx('Its music') : tx('Its parts'), h('div.phrases', {}, sectionsOf(t).map((s) => row({ part: t.stems ? 'music' : 'full', from: s.at, len: s.end - s.at, label: BLOCK_NAME[s.what], color: BLOCK_COLOR[s.what] })))),
      this.group(null, this.tools(session.p.tracks.length > 1 && t.stems ? ['note', tx('Make it the music'), () => session.propose({ idea: 'breaks', base: ref })] : null, ['trash', tx('Remove'), () => session.removeSource(ref)])),
    ];
  }
}
