// The mashup being made: the project and everything done to it (undo, redo), its file, what is selected.
// Whoever changes it goes through here: the mouse, the keyboard, the AI, an agent.
import { runOps, assistPrompt, IDEAS, readAnswer } from '../shared/assist.js';
import { errText, tx } from '../shared/i18n.js';
import { apply, endOf, findTracks, History, laneOf, lengthOf, newProject, together, trackOf } from '../shared/project.js';
import { alone, ideasFor, propose, roles } from '../shared/propose.js';
import { fmtTime } from './ui/dom.js';
import { ACTION_NAME, PART_NAME } from './ui/names.js';

const newId = () => `mash-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

export class Session extends EventTarget {
  constructor({ library, bank, player }) {
    super(); this.library = library; this.bank = bank; this.player = player; this.history = new History(newProject({ id: newId(), name: tx('New mashup'), now: Date.now() }));
    this.file = null; this.sel = { clips: new Set(), actions: new Set(), source: null, mark: null }; this.jobs = new Map(); this.idea = null; this.auto = null; this.missing = new Set(); this.pairs = new Set(); this.exported = null;
    this.solo = new Set(); // lanes heard alone: only while working, never in the file nor in the export
    player.set(this.p);
  }
  get p() { return this.history.project; }
  get dirty() { return this.history.dirty && (this.p.tracks.length > 0 || !!this.file); }
  say(name, detail) { this.dispatchEvent(new CustomEvent(name, { detail })); }
  tell(text, kind = '') { this.say('tell', { text, kind }); }

  // ---- changes

  /** One operation or several as one step. What was made, or null when it makes no sense (the reason is shown). */
  edit(ops, label, { merge = null, quiet = false } = {}) {
    let { p } = this; const made = [];
    try { for (const op of [].concat(ops)) { const r = apply(p, op); p = r.project; made.push(...r.made); } } catch (err) { if (!quiet) this.tell(errText(err), 'bad'); return null; }
    this.take(p, label, merge); return made;
  }
  /** The project as it is now, whatever made it. */
  take(p, label, merge = null) { if (p === this.p) return; this.history.push(p, label, merge); this.changed(); }
  changed() {
    const { p } = this; const has = (l) => new Set(l.map((x) => x.id)); const c = has(p.clips); const a = has(p.actions); const s = this.sel;
    s.clips = new Set([...s.clips].filter((x) => c.has(x))); s.actions = new Set([...s.actions].filter((x) => a.has(x))); if (s.source && !trackOf(p, s.source)) s.source = null; if (s.mark && !p.marks.some((m) => m.id === s.mark)) s.mark = null;
    this.player.set(this.heard); this.keepSoon(); this.say('change');
  }
  undo() { if (!this.history.canUndo) return; const what = this.history.undoLabel; this.history.undo(); this.changed(); this.say('step', what); }
  redo() { if (!this.history.canRedo) return; const what = this.history.redoLabel; this.history.redo(); this.changed(); this.say('step', what); }

  select({ clips = [], actions = [], source = null, mark = null } = {}, { add = false, alone: only = false } = {}) {
    const ids = only ? clips : together(this.p, clips); const s = this.sel;
    if (!add) { this.sel = { clips: new Set(ids), actions: new Set(actions), source, mark }; } else { const flip = (set, l) => { const all = l.every((x) => set.has(x)); for (const x of l) if (all) set.delete(x); else set.add(x); }; flip(s.clips, ids); flip(s.actions, actions); s.source = null; s.mark = null; }
    this.say('select');
  }
  get picked() { return this.sel.clips.size + this.sel.actions.size > 0; }

  /** The project as it is played here: the lanes that are not listened to are quiet. */
  get heard() { const { p, solo } = this; if (!solo.size) return p; const mix = { ...p.mix }; for (const lane of new Set(p.clips.map(laneOf))) if (!solo.has(lane)) mix[lane] = { ...mix[lane], mute: true }; return { ...p, mix }; }
  setSolo(lanes, on) { for (const l of lanes) if (on) this.solo.add(l); else this.solo.delete(l); this.player.set(this.heard); this.say('select'); }

  // ---- what the keys and the menus do with the selection

  chosen() { const { p, sel } = this; return { clips: p.clips.filter((c) => sel.clips.has(c.id)), actions: p.actions.filter((a) => sel.actions.has(a.id)) }; }
  remove() {
    const { clips, actions } = this.chosen(); const { mark } = this.sel; const ops = [...(clips.length ? [{ do: 'deleteClips', ids: clips.map((c) => c.id) }] : []), ...(actions.length ? [{ do: 'deleteActions', ids: actions.map((a) => a.id) }] : []), ...(mark ? [{ do: 'deleteMark', id: mark }] : [])];
    if (ops.length) this.edit(ops, clips.length ? tx('Delete') : actions.length ? tx`Delete: ${ACTION_NAME[actions[0].type]}` : tx('Delete the mark'));
  }
  /** A copy right after: what is selected keeps its place in the blocks. */
  duplicate() {
    const { clips, actions } = this.chosen(); const all = [...clips, ...actions]; if (!all.length) return; const by = Math.max(...all.map(endOf)) - Math.min(...all.map((x) => x.at));
    const made = this.edit([...(clips.length ? [{ do: 'duplicateClips', ids: clips.map((c) => c.id), at: Math.min(...clips.map((c) => c.at)) + by }] : []), ...actions.map((a) => ({ do: 'addAction', type: a.type, lane: a.lane, at: a.at + by, len: a.len, value: a.value }))], tx('Duplicate')); if (made) this.select({ clips: made.filter((x) => x[0] === 'c'), actions: made.filter((x) => x[0] === 'a') }, { alone: true });
  }
  /** Cuts at a beat: what is selected there, or everything that plays there. */
  split(at) { const cut = (l) => l.filter((c) => c.at < at - 0.1 && endOf(c) > at + 0.1).map((c) => c.id); const { clips } = this.chosen(); const ids = clips.length ? cut(clips) : cut(this.p.clips); if (!ids.length) { this.tell(tx('Nothing to split there')); return; } const made = this.edit({ do: 'splitClips', ids, at }, tx('Split')); if (made && clips.length) this.select({ clips: made }, { alone: true }); }
  toggleMute() { const { clips } = this.chosen(); if (!clips.length) return; const mute = !clips.every((c) => c.mute); this.edit({ do: 'setClips', ids: clips.map((c) => c.id), mute }, mute ? tx('Mute') : tx('Unmute')); }
  nudge(by) {
    const { clips, actions } = this.chosen(); const all = [...clips, ...actions]; if (!all.length) return; const d = Math.max(by, -Math.min(...all.map((x) => x.at))); if (!d) return;
    this.edit([...(clips.length ? [{ do: 'moveClips', ids: clips.map((c) => c.id), by: d }] : []), ...(actions.length ? [{ do: 'setAction', ids: actions.map((a) => a.id), by: d }] : [])], tx('Move'), { merge: 'nudge' });
  }
  all() { const { p } = this; this.select({ clips: p.clips.map((c) => c.id), actions: p.actions.map((a) => a.id) }, { alone: true }); }
  /** Where an action goes when no place was shown: the lanes of what is selected, or the master. */
  lanesPicked() { const { clips, actions } = this.chosen(); if (clips.length) return [...new Set(clips.map(laneOf))]; if (actions.length) return [...new Set(actions.map((a) => a.lane))]; return [this.sel.source ?? 'master']; }

  /** A piece of a source on the timeline; what was under it goes. */
  placePhrase(ref, part, from, len, at) { const made = this.edit({ do: 'addClip', track: ref, part, at, len, from }, tx`Add: ${PART_NAME[part] ?? part}`); if (made) this.select({ clips: made }); return made; }
  removeSource(ref) { const t = trackOf(this.p, ref); if (t) this.edit({ do: 'removeTrack', ref }, tx`Remove ${t.title}`); }

  // ---- work that takes time

  async busy(text, fn) { const key = {}; this.jobs.set(key, text); this.say('busy'); try { return await fn(); } finally { this.jobs.delete(key); this.say('busy'); } }

  // ---- tracks

  /** A track of the collection, listened to: a source. Stems that are faulty are never used without asking. */
  async listen(id, { whole = false } = {}) {
    const t = this.library.get(id); if (!t) throw new Error(tx('This track is not in the collection any more'));
    return this.busy(tx`Listening to ${t.title}…`, async () => {
      const d = await this.bank.info(id); if (d?.stems?.playable && d.stems.fault && !whole) throw Object.assign(new Error(tx`The stems of ${t.title} are faulty: make them again in Reboxed`), { fault: d.stems.fault });
      const r = await this.bank.listen(id, { asFull: whole }); if (r.sure < 0.3) this.say('unsure', r); return r;
    });
  }

  /**
   * Adds a track to the mashup. The first one is placed whole; a second one that can sing gets an arrangement
   * at once, as long as nothing was changed by hand. how: 'only' (nothing is placed), 'voice', 'music'.
   */
  async add(id, { how = 'auto', whole = false } = {}) {
    if (this.p.tracks.some((t) => t.id === id)) { this.tell(tx('This track is already in the mashup')); return null; }
    let track; try { track = await this.listen(id, { whole }); } catch (err) { if (err.fault && !whole) { this.say('faulty', { id, how }); return null; } this.tell(errText(err), 'bad'); return null; }
    const untouched = !this.p.clips.length || this.p === this.auto; let r; try { r = apply(this.p, { do: 'addTrack', track }); } catch (err) { this.tell(errText(err), 'bad'); return null; }
    let p = r.project; const [ref] = r.made; const t = trackOf(p, ref); if (p.tracks.length === 1) p = apply(p, { do: 'setName', name: t.title }).project; let idea = null;
    if (how !== 'only' && untouched) {
      if (p.tracks.length > 1 && how === 'music' && roles(p, ref)) idea = propose(p, { idea: 'breaks', base: ref }); else if (p.tracks.length > 1) idea = propose(p, { idea: 'breaks' });
      const ops = idea?.ops ?? (p.clips.length ? [] : alone(t)); for (const op of ops) p = apply(p, op).project; if (p.tracks.length === 2 && this.p.name === this.p.tracks[0]?.title) p = apply(p, { do: 'setName', name: `${p.tracks[1].title} x ${p.tracks[0].title}`.slice(0, 118) }).project;
    }
    const before = this.p; this.take(p, tx`Add ${t.title}`); if (untouched && how !== 'only') this.auto = this.p; if (idea) this.noteIdea(idea.idea, 0, idea.base); this.sel = { clips: new Set(), actions: new Set(), source: ref, mark: null }; this.say('select');
    if (!before.tracks.length) this.say('fresh'); else if (!t.stems) this.tell(tx`${t.title} has no stems: it can only play whole. Make them in Reboxed to take its voice.`); else if (!idea && how !== 'only') this.tell(tx`${t.title} is there: place its phrases from the panel on the right`); return ref;
  }

  /** An arrangement: this idea, or the next one. From nothing: two tracks of the list that go well together. */
  async propose({ idea = null, turn = 0, base = null, list = null } = {}) {
    if (!this.p.tracks.length) return this.fromNothing(list ?? this.library.tracks); const { p } = this;
    if (p.tracks.length === 1) { const [v] = this.library.voicesFor(this.library.get(p.tracks[0].id) ?? p.tracks[0], 1, p); if (!v) { this.tell(tx('No voice of the collection goes with this track (tempo, key, stems)'), 'bad'); return null; } return this.add(v.track.id, { how: this.p === this.auto || !this.p.clips.length ? 'auto' : 'only' }).then((ref) => (ref && !this.idea ? this.propose({ idea: 'breaks' }) : ref)); }
    const list2 = ideasFor(p); if (!list2.length) { this.tell(tx('Two tracks with stems are needed, one of them sung'), 'bad'); return null; }
    const now = this.idea && list2.includes(this.idea.name) ? this.idea : null; let name = idea; let n = turn; let b = base; if (!name) { const i = now ? list2.indexOf(now.name) + 1 : 0; name = list2[i % list2.length]; n = (now?.turn ?? 0) + (i >= list2.length ? 1 : 0); b = now?.base ?? null; }
    let x = null; for (let k = 0; k < list2.length * 2 && !x; k++) { x = propose(p, { idea: name, turn: n, base: name === 'swap' ? null : b }); if (!x) name = list2[(list2.indexOf(name) + 1) % list2.length]; } if (!x) { this.tell(tx('Two tracks with stems are needed, one of them sung'), 'bad'); return null; }
    let q = p; for (const op of x.ops) q = apply(q, op).project; this.take(q, tx`Idea: ${this.ideaName(x.idea)}`); this.auto = this.p; this.noteIdea(x.idea, n, name === 'swap' ? null : b); return x.idea;
  }
  noteIdea(name, turn, base) { this.idea = { name, turn, base }; this.say('idea'); }
  ideaName(name) { return { breaks: tx('voice on the breaks'), hook: tx('with a hook on the drops'), short: tx('short version'), switch: tx('drop switch'), duet: tx('duet'), swap: tx('roles swapped') }[name] ?? name; }
  async fromNothing(list) {
    const pair = this.library.pair(list, this.pairs); if (!pair) { this.tell(this.library.reading ? tx('The stems are still being read: try again in a moment') : tx('No two tracks go together here: stems, a voice, close tempo and key are needed'), 'bad'); return null; } this.pairs.add(`${pair.base.id}|${pair.voice.id}`);
    const a = await this.add(pair.base.id); if (!a) return null; await this.add(pair.voice.id); return this.idea?.name ?? null;
  }

  // ---- in plain words

  /** Fits of the collection the AI may add. */
  fitsForAi() { const { p } = this; const list = p.tracks.length ? this.library.voicesFor(this.library.get(p.tracks[0].id) ?? p.tracks[0], 30, p) : [...this.library.tracks].filter((t) => this.library.usable(t)).sort(() => Math.random() - 0.5).slice(0, 40).map((track) => ({ track, reasons: [`${this.library.sung(track)} bars sung`] })); return list.map((x) => ({ id: x.track.id, title: x.track.title, artist: x.track.artist, bpm: x.track.bpm, key: x.track.key, why: (x.reasons ?? []).join(', ') })); }
  async assist(wish) {
    const { p } = this; const s = this.sel; const selection = [...s.clips, ...s.actions].join(', ') || (s.source ? `track ${s.source}` : null); const answer = readAnswer(await this.busy(tx('The AI is thinking…'), () => window.rm.ai.ask(assistPrompt(p, wish, { fits: this.fitsForAi(), selection }))));
    if (this.p !== p) throw new Error(tx('The mashup was changed meanwhile: ask again')); const r = await runOps(p, answer.ops, { listen: (id) => this.listen(id) }); if (this.p !== p) throw new Error(tx('The mashup was changed meanwhile: ask again')); this.take(r.project, `✦ ${String(wish).slice(0, 60)}`); return { say: answer.say, done: r.done, errors: r.errors };
  }
  /** Operations from an agent, as one step. */
  async run(ops, label = tx('Change by an agent')) { const { p } = this; const r = await runOps(p, ops, { listen: (id) => this.listen(id) }); if (this.p !== p) throw new Error('The mashup was changed by hand meanwhile: read it again'); this.take(r.project, label); return r; }

  // ---- the file

  replace(p, { file = null, saved = true } = {}) { this.player.stop(0); this.history.reset(p); if (!saved) this.history.saved = null; this.file = file; this.idea = null; this.auto = null; this.missing = new Set(); this.sel = { clips: new Set(), actions: new Set(), source: null, mark: null }; this.exported = null; this.solo.clear(); this.player.at = 0; this.player.setLoop(null); this.player.set(p); this.keepSoon(); this.say('change'); this.say('select'); this.say('file'); this.say('fresh'); this.bank.tidy(p); }
  fresh(name = tx('New mashup')) { this.replace(newProject({ id: newId(), name, now: Date.now() })); }
  async open(file = null) {
    const r = await window.rm.project.open(file); if (!r) return false; const { project, missing } = findTracks(r.project, this.library.tracks); this.replace(project, { file: r.file }); this.missing = new Set(missing.map((t) => t.ref));
    if (missing.length) this.tell(tx`Not in the collection any more, silent here: ${missing.map((t) => t.title).join(', ')}`, 'bad'); if (r.left) this.tell(tx`${r.left} things of this file could not be read and were left out`, 'bad'); this.say('change'); return true;
  }
  async save({ as = false } = {}) {
    const { p } = this; const r = await window.rm.project.save(p, this.file, as); if (!r) return false; this.file = r.file; if (this.p === p || this.history.list.some((x) => x.project === p)) this.history.saved = p; this.keepSoon(); this.say('file'); return true;
  }
  /** Kept aside while it is not saved: found again after a crash. */
  keepSoon() { clearTimeout(this.keeping); this.keeping = setTimeout(() => this.keepNow(), 1200); }
  keepNow() { clearTimeout(this.keeping); return window.rm.project.keep(this.dirty ? { file: this.file, project: this.p } : null).catch((err) => console.warn('recovery', err.message)); }
  async recover() { const k = await window.rm.project.kept(); if (!k) return null; const { project, missing } = findTracks(k.project, this.library.tracks); return { at: k.at, name: project.name, take: () => { this.replace(project, { file: k.file, saved: false }); this.missing = new Set(missing.map((t) => t.ref)); this.say('change'); this.say('file'); } }; }

  /** What the finished mashup is called when nobody said otherwise. */
  about() { const { p } = this; const voices = p.tracks.filter((t) => p.clips.some((c) => c.track === t.ref && ['vocals', 'full'].includes(c.part))); const base = p.tracks.find((t) => p.clips.some((c) => c.track === t.ref && c.part !== 'vocals')) ?? p.tracks[0]; const names = [...new Set([...voices.filter((t) => t !== base), base].filter(Boolean).map((t) => t.artist).filter(Boolean))]; return { title: p.about.title || p.name, artist: p.about.artist || names.join(' x '), genre: p.about.genre || base?.genre || '' }; }
  get length() { return lengthOf(this.p); }
  get time() { return fmtTime((this.length * 60) / this.p.bpm); }
}
export { IDEAS };
