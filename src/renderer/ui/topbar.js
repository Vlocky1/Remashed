// The top bar, laid out like Reboxed's: the project on the left, what is done with it in the middle, the
// settings on the right.
import { tx } from '../../shared/i18n.js';
import { contextMenu, h, put } from './dom.js';
import { icon } from './icons.js';

export class TopBar {
  /** @param {{session: object, player: object, do: Record<string, Function>}} o do: what the buttons start */
  constructor({ session, bank, run }) {
    this.session = session; this.bank = bank; const btn = (name, label, title, fn, cls = '') => h(`button.gbtn${cls}`, { type: 'button', title, onclick: fn }, icon(name), h('span', {}, label));
    this.name = h('button.pname', { type: 'button', title: tx('Rename the mashup'), onclick: () => run.rename() }); this.dot = h('i.unsaved', { title: tx('Not saved yet') });
    this.undo = h('button.gbtn.solo', { type: 'button', onclick: () => session.undo() }, icon('undo')); this.redo = h('button.gbtn.solo', { type: 'button', onclick: () => session.redo() }, icon('redo'));
    this.ideas = btn('sparkle', tx('Propose'), tx('A whole mashup in one click: Remashed places the voice of a track on the music of another'), () => run.propose(), '.ai'); this.other = btn('again', tx('Another idea'), tx('The same tracks arranged another way'), () => run.propose());
    this.export = btn('export', tx('Export MP3'), tx('Makes the MP3: Reboxed finds it by itself in the playlist Remashed (Ctrl+E)'), () => run.export(), '.go'); this.work = h('span.work', { hidden: true }, h('i.spin'), h('span')); this.pill = h('button.update-pill', { type: 'button', hidden: true });
    const openBtn = btn('open', tx('Open'), tx('Open a mashup (Ctrl+O)'), () => run.open()); const more = h('button.gbtn.more', { type: 'button', title: tx('The last ones'), onclick: async (e) => { const r = openBtn.getBoundingClientRect(); void e; const l = await window.rm.project.recents(); contextMenu(r.left, r.bottom + 4, [...l.map((x) => ({ label: x.name, hint: x.file, icon: 'wave', disabled: !x.there, action: () => run.open(x.file) })), l.length ? '-' : null, { label: l.length ? tx('Browse…') : tx('Nothing opened yet: browse…'), icon: 'folder', action: () => run.open() }]); } }, '▾');
    this.el = h('header.gbar', {},
      h('div.gbar-left', {}, h('div.wordmark', {}, h('img', { src: 'assets/logo.svg', alt: '' }), h('span', {}, 're', h('b', {}, 'mash'), 'ed')), h('div.pbox', {}, this.name, this.dot)),
      h('div.gbar-center', {},
        h('div.ggroup', {}, btn('fresh', tx('New'), tx('A new mashup (Ctrl+N)'), () => run.fresh()), openBtn, more, btn('save', tx('Save'), tx('Save the project (Ctrl+S); right click: save as…'), () => run.save(), '.save')),
        h('div.ggroup', {}, this.undo, this.redo), h('div.ggroup', {}, this.ideas, this.other), h('div.ggroup', {}, this.export)),
      h('div.gbar-right', {}, this.work, this.pill,
        h('button.lbtn', { type: 'button', title: tx('How it works, and the keys'), onclick: () => run.help() }, icon('help')), h('button.lbtn', { type: 'button', title: tx('Appearance: themes, colours, size'), onclick: () => run.settings('appearance') }, icon('palette')), h('button.lbtn', { type: 'button', title: tx('Settings'), onclick: () => run.settings() }, icon('gear'))));
    this.el.querySelector('.save').addEventListener('contextmenu', (e) => { e.preventDefault(); contextMenu(e.clientX, e.clientY, [{ label: tx('Save as… (Ctrl+Shift+S)'), icon: 'save', action: () => run.save(true) }, session.file ? { label: tx('Show the file'), icon: 'folder', action: () => window.rm.project.show(session.file) } : null]); });
    for (const n of ['change', 'file', 'busy', 'idea']) session.addEventListener(n, () => this.render()); bank.addEventListener('busy', () => this.render()); this.render();
  }
  render() {
    const { session: s } = this; const hi = s.history; put(this.name, s.p.name); this.dot.hidden = !s.dirty; this.name.title = s.file ? `${tx('Rename the mashup')}\n${s.file}` : tx('Rename the mashup'); this.undo.disabled = !hi.canUndo; this.redo.disabled = !hi.canRedo;
    this.undo.title = hi.canUndo ? tx`Undo: ${hi.undoLabel} (Ctrl+Z)` : tx('Nothing to undo'); this.redo.title = hi.canRedo ? tx`Redo: ${hi.redoLabel} (Ctrl+Y)` : tx('Nothing to redo'); this.other.hidden = s.p.tracks.length < 2; this.export.disabled = !s.p.clips.length;
    const job = [...s.jobs.values()].at(-1) ?? (this.bank.busy ? tx('Preparing the sound…') : ''); clearTimeout(this.wait); if (job) { put(this.work.lastChild, job); if (this.work.hidden) this.wait = setTimeout(() => { this.work.hidden = false; }, s.jobs.size ? 0 : 250); } else this.wait = setTimeout(() => { this.work.hidden = true; }, 200);
  }
  /** A newer Remashed: a pill, never a window in the middle of work. */
  update(info, fn) { this.pill.hidden = !info?.newer; if (info?.newer) { put(this.pill, tx`Update ${info.latest}`); this.pill.onclick = fn; } }
}
