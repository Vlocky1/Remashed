// Remashed: a mashup editor on Reboxed's collection. This module starts everything and holds the commands
// the buttons, the menus and the keys share.
import { errText, lang, locale, tx } from '../shared/i18n.js';
import { lengthOf, snap, trackOf } from '../shared/project.js';
import { sectionsOf, takes } from '../shared/propose.js';
import { agentDoor } from './agent.js';
import { Bank } from './audio/bank.js';
import { Player } from './audio/player.js';
import { Library } from './library.js';
import { Preview } from './preview.js';
import { Session } from './session.js';
import { Settings } from './settings.js';
import { applyTheme } from './themes.js';
import { Browser } from './ui/browser.js';
import { closeMenu, contextMenu, h, modal, promptText, toast } from './ui/dom.js';
import { openExport } from './ui/export.js';
import { icon } from './ui/icons.js';
import { Inspector } from './ui/inspector.js';
import { introWanted, playIntro } from './ui/intro.js';
import { openHelp, openSettings, openUpdate } from './ui/settings.js';
import { Timeline } from './ui/timeline.js';
import { TopBar } from './ui/topbar.js';
import { Transport } from './ui/transport.js';
import { Waves } from './ui/waves.js';

const smoke = new URLSearchParams(location.search).has('smoke');
const typing = (e) => e.target instanceof HTMLElement && !!e.target.closest('input:not([type=range]):not([type=checkbox]), textarea, select, [contenteditable]');

class App {
  constructor() { this.settings = new Settings(); this.library = new Library(); this.bank = new Bank({ read: (id, part) => window.rm.lib.audio(id, part), details: (id) => window.rm.lib.details(id) }); this.player = new Player(this.bank); this.session = new Session(this); this.preview = new Preview(this.player); this.waves = new Waves(this.bank); }

  async start() {
    document.documentElement.lang = lang; if (smoke) document.documentElement.dataset.animForce = 'off'; await this.settings.refresh(); this.applyLook(); let ready; if (!smoke && introWanted()) playIntro({ ready: new Promise((ok) => { ready = ok; }) });
    const run = this.commands(); this.run = run; this.timeline = new Timeline(this); this.topbar = new TopBar({ ...this, run }); this.transport = new Transport(this); this.inspector = new Inspector({ ...this, run }); this.browser = new Browser({ ...this, run }); const desk = h('div.desk', {}, this.timeline.el, this.inspector.el); this.splitter = h('div.split', { title: tx('Drag: more room for the timeline or for the collection. Double click: as it was.') });
    this.root = h('div.app', {}, this.topbar.el, this.transport.el, desk, this.splitter, this.browser.el); for (const c of [...document.body.children]) if (!c.classList.contains('intro')) c.remove(); document.body.prepend(this.root); this.layout(); this.listen(); this.hero();
    await this.library.load().catch((err) => toast(errText(err), 6000)); this.hero(); agentDoor(this); await this.begin().catch((err) => toast(errText(err), 6000)); ready?.(); this.ready = true;
    if (!smoke) { window.addEventListener('focus', () => this.back()); if (this.settings.updates) setTimeout(() => this.checkUpdate(), 4000); } else import('./smoke.js').then((m) => m.run(this)).catch((err) => window.rm.smoke.done({ steps: [{ name: 'the self-test starts', ok: false, info: String(err?.stack ?? err) }] }));
  }
  applyLook() { applyTheme(this.settings.look); }
  /** Back to this window: Reboxed may have another look, new tracks, new stems. */
  async back() { if (await this.settings.refresh()) this.applyLook(); if (await this.library.refresh().catch(() => false)) this.bank.forget(); }
  async checkUpdate() { const u = await window.rm.update.check().catch(() => null); if (u) this.topbar.update(u, () => openUpdate(this, u)); return u; }

  /** What was asked when it started: a file (double click, Reboxed), or the work that was lost. */
  async begin() {
    const file = await window.rm.asked(); const kept = smoke ? null : await this.session.recover();
    if (kept) { const when = new Date(kept.at).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' }); if (await modal(tx('Work that was not saved'), h('p', {}, tx`Remashed stopped before "${kept.name}" was saved (${when}).`), [{ label: tx('Take it back'), value: true, primary: true }, { label: tx('Forget it'), value: false }])) { kept.take(); if (!file) return; await this.session.keepNow(); } else await window.rm.project.keep(null); }
    if (file) await this.run.open(file);
  }

  // ---- commands

  commands() {
    const { session, player, settings } = this; const safely = async (fn) => { try { return await fn(); } catch (err) { console.warn(err); toast(errText(err), 6000); return null; } };
    let proposing = false; return {
      rename: async () => { const name = await promptText(tx('Name of the mashup'), session.p.name); if (name) session.edit({ do: 'setName', name }, tx('Rename')); },
      fresh: async () => { if (await this.leave()) session.fresh(); }, freshWith: (id) => safely(async () => { if (await this.leave()) { session.fresh(); await session.add(id); } }),
      open: (file = null) => safely(async () => { if (await this.leave()) await session.open(file); }), save: (as = false) => safely(async () => { if (await session.save({ as })) toast(tx`Saved: ${session.p.name}`); }),
      propose: (o = {}) => safely(async () => { if (proposing) return; proposing = true; try { await session.propose({ list: this.browser.list === 'fits' ? null : this.browser.rows, ...o }); } finally { proposing = false; } }),
      add: (id, o) => safely(() => session.add(id, o)), drop: (id, at) => safely(() => this.drop(id, at)), export: () => safely(() => openExport(this)), settings: (tab) => safely(() => openSettings(this, tab)), help: () => openHelp(), play: () => this.transport.toggle(), loop: () => this.transport.toggleLoop(), split: () => session.split(snap(session.p, player.beat, Math.min(settings.snap === 'block' ? 1 : settings.snap || 0.25, 1))),
    };
  }
  /** A track dropped on the timeline: its best phrase (or its music when nobody sings) where it was dropped. */
  async drop(id, at) {
    const { session } = this; if (!session.p.tracks.length) return session.add(id); const there = session.p.tracks.find((t) => t.id === id); const ref = there?.ref ?? await session.add(id, { how: 'only' }); if (!ref) return null; const t = trackOf(session.p, ref); const [v] = t.stems ? takes(t, 32) : []; const s = sectionsOf(t).find((x) => x.what === 'drop') ?? sectionsOf(t)[0];
    if (v) return session.placePhrase(ref, 'vocals', v.from, 32, at); return s ? session.placePhrase(ref, t.stems ? 'music' : 'full', s.at, Math.min(64, s.end - s.at), at) : null;
  }
  /** Before the open mashup goes away: true when it may. */
  async leave() {
    const { session } = this; if (!session.dirty) return true; const r = await modal(tx`Save "${session.p.name}"?`, h('p', {}, tx('It has changes that are not saved.')), [{ label: tx('Save'), value: 'save', primary: true }, { label: tx('Do not save'), value: 'no' }, { label: tx('Cancel'), value: null }]);
    if (r === 'save') return session.save().catch((err) => { toast(errText(err), 6000); return false; }); if (r === 'no') { await window.rm.project.keep(null); return true; } return false;
  }

  // ---- what happens

  listen() {
    const { session, player, bank, timeline, preview, settings } = this;
    session.addEventListener('tell', (e) => toast(e.detail.text, e.detail.kind === 'bad' ? 6500 : 4500).classList.toggle('bad', e.detail.kind === 'bad')); session.addEventListener('change', () => this.hero()); timeline.addEventListener('delete', () => session.remove()); timeline.addEventListener('duplicate', () => session.duplicate()); timeline.addEventListener('source', (e) => this.sourceMenu(e.detail));
    session.addEventListener('unsure', (e) => toast(tx`The beats of ${e.detail.title} could not be checked on its kicks: listen, and use "Timing" if they are off`, 7000)); session.addEventListener('faulty', async (e) => { const t = this.library.get(e.detail.id); if (await modal(tx('Faulty stems'), h('p', {}, tx`The stems of ${t?.title ?? ''} have holes or distortion: a mashup made with them would sound bad. Make them again in Reboxed, or use the whole track as it is.`), [{ label: tx('Use the whole track'), value: true, primary: true }, { label: tx('Cancel'), value: false }])) this.run.add(e.detail.id, { how: 'only', whole: true }); });
    bank.addEventListener('failed', (e) => { const { track, part } = e.detail; toast(tx`The sound of ${track.title} (${part}) cannot be read: it stays silent`, 6500).classList.add('bad'); }); preview.addEventListener('failed', (e) => toast(errText(e.detail), 5000));
    let looping = false; const frame = () => { timeline.frame(); this.transport.frame(); if (player.playing || this.transport.lit) requestAnimationFrame(frame); else { looping = false; timeline.placeHead(); } }; player.addEventListener('state', () => { timeline.placeHead(); if (!looping && player.playing) { looping = true; requestAnimationFrame(frame); } });
    window.rm.project.onAsked((file) => this.run.open(file)); window.rm.onClosing(async () => { if (this.closing) return; this.closing = true; try { if (await this.leave()) { player.stop(); clearTimeout(session.keeping); await window.rm.project.keep(null); await window.rm.close(); } } finally { this.closing = false; } });
    window.addEventListener('keydown', (e) => this.keys(e)); window.addEventListener('contextmenu', (e) => { if (!typing(e)) e.preventDefault(); }); window.addEventListener('dragover', (e) => e.preventDefault()); window.addEventListener('drop', (e) => e.preventDefault()); window.addEventListener('resize', () => closeMenu());
    const { splitter } = this; splitter.onpointerdown = (e) => { splitter.setPointerCapture(e.pointerId); const y0 = e.clientY; const h0 = this.browser.el.offsetHeight; const move = (ev) => { settings.browser = h0 - (ev.clientY - y0); this.layout(); }; splitter.onpointermove = move; splitter.onpointerup = splitter.onpointercancel = () => { splitter.onpointermove = null; settings.save(); }; }; splitter.ondblclick = () => { settings.browser = 270; this.layout(); settings.save(); }; window.addEventListener('resize', () => this.layout());
  }
  /** The collection never eats the timeline, nor the other way round. */
  layout() { const room = innerHeight - 34 - 46 - 6; const n = Math.max(110, Math.min(room - 190, this.settings.browser)); this.root.style.setProperty('--browser', `${n}px`); }

  sourceMenu({ ref, x, y }) {
    const { session, preview } = this; const t = trackOf(session.p, ref); if (!t) return; session.select({ source: ref }); const many = session.p.tracks.length > 1; contextMenu(x, y, [{ label: tx('Listen to the track'), icon: 'play', action: () => preview.toggle(`row|${t.id}`, t.id, null, t.duration * 0.3) }, many && t.stems ? { label: tx('Make it the music'), icon: 'note', action: () => this.run.propose({ idea: 'breaks', base: ref }) } : null, { label: tx('Select its clips'), icon: 'wave', action: () => session.select({ clips: session.p.clips.filter((c) => c.track === ref).map((c) => c.id) }, { alone: true }) }, '-', { label: tx('Remove from the mashup'), icon: 'trash', action: () => session.removeSource(ref) }]);
  }

  keys(e) {
    if (typing(e) || document.querySelector('.overlay, .intro:not(.out)')) return; const { session, player, timeline, run } = this; const ctrl = e.ctrlKey || e.metaKey; const k = e.key.length === 1 ? e.key.toLowerCase() : e.key; const step = settingsStep(this.settings.snap); const go = (fn) => { e.preventDefault(); fn(); };
    if (ctrl) { const map = { z: () => (e.shiftKey ? session.redo() : session.undo()), y: () => session.redo(), s: () => run.save(e.shiftKey), o: () => run.open(), n: () => run.fresh(), e: () => run.export(), a: () => session.all(), d: () => session.duplicate(), f: () => { this.browser.search.focus(); this.browser.search.select(); } }; if (map[k]) go(map[k]); return; }
    const arrow = (d) => { if (session.picked) session.nudge(d * step); else { const b = Math.max(0, snap(session.p, player.beat, Math.max(1, step)) + d * Math.max(1, step)); player.seek(b); timeline.show(b); } };
    const map = { ' ': () => run.play(), Delete: () => session.remove(), Backspace: () => session.remove(), s: run.split, m: () => session.toggleMute(), l: run.loop, Home: () => { player.seek(0); timeline.show(0); }, End: () => { const n = lengthOf(session.p); player.seek(Math.max(0, n - 16)); timeline.show(n - 16); }, ArrowLeft: () => arrow(-1), ArrowRight: () => arrow(1), '+': () => timeline.zoom(1.5), '=': () => timeline.zoom(1.5), '-': () => timeline.zoom(1 / 1.5), 0: () => timeline.fit(), Escape: () => { closeMenu(); session.select({}); } }; if (map[k] && !(k === ' ' && e.repeat)) go(map[k]);
  }

  /** What the empty timeline says. */
  hero() {
    const { timeline, run, library, session } = this; if (session.p.tracks.length) return; const last = h('div.hero-last'); timeline.empty.replaceChildren(h('div.hero', {}, h('h2', {}, tx('The voice of one track on the music of another')), h('p', {}, library.found || !this.ready ? tx('One click makes the whole mashup from your collection. Then you change what you want.') : tx('Reboxed is not installed on this computer, or its collection is empty. Remashed uses the tracks and the stems of Reboxed.')), h('div.hero-tools', {}, h('button.dbtn.ai-btn.big', { type: 'button', disabled: !library.found, onclick: () => run.propose() }, icon('sparkle'), h('span', {}, tx('Propose me a mashup'))), h('button.dbtn.big', { type: 'button', onclick: () => run.open() }, icon('open'), h('span', {}, tx('Open…'))), h('button.dbtn.big', { type: 'button', onclick: () => run.help() }, icon('help'), h('span', {}, tx('How it works')))), h('small', {}, tx('Or double click a track below: its music becomes the base.')), last));
    window.rm.project.recents().then((l) => { const there = l.filter((x) => x.there).slice(0, 4); if (there.length) last.replaceChildren(h('span', {}, tx('The last ones:')), ...there.map((x) => h('button.link', { type: 'button', title: x.file, onclick: () => run.open(x.file) }, x.name))); });
  }
}
/** How far an arrow moves things. */
const settingsStep = (s) => (s === 'block' ? 32 : s || 0.25);

const app = new App(); window.rmApp = app;
app.start().catch((err) => { console.error(err); document.body.textContent = String(err?.message ?? err); });
