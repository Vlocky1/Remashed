// The DJ screen: ask for something (or tap a vibe), it plays. What plays now, what the DJ says, what
// comes next and how it will get there; Passer, pause, the voice, and the set kept for Reboxed.
import { h, toast } from './dom.js';
import { energyOf } from '../shared/dj.js';

const STYLE = { mashup: '✦ Mashup', bass_swap: 'Échange des basses', filter: 'Filtre', cut: 'Coupure', fade: 'Fondu' };
const fmt = (s) => (s == null || !Number.isFinite(s) ? '—' : `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`);
const r1 = (x) => Math.round(x * 10) / 10;

export class DjView {
  constructor(app, session, voice) {
    this.app = app; this.s = session; this.voice = voice;
    this.art = new Map();
    this.el = h('div.dj');
    this.line = ''; this.speaking = false;
    voice.onLine = (t) => { this.line = t; this.renderLine(); };
    session.addEventListener('change', (e) => { if (e.detail === 'pos') this.renderPos(); else this.render(); });
    this.build();
  }

  build() {
    this.ask = h('input.dj-ask', { type: 'text', placeholder: 'Dis au DJ ce que tu veux… « du rawstyle qui monte », « tranquille », « plein de mashups »', onkeydown: (e) => { if (e.key === 'Enter') this.go(this.ask.value); } });
    this.goBtn = h('button.dj-go', { onclick: () => this.go(this.ask.value) }, '▶ LANCER LE DJ');
    this.chips = h('div.dj-chips');
    this.stage = h('div.dj-stage');
    this.side = h('div.dj-side');
    this.el.replaceChildren(h('div.dj-main', {}, h('div.dj-askrow', {}, this.ask, this.goBtn), this.chips, this.stage), this.side);
    this.render();
  }

  chipList() {
    const genres = this.s.genres().slice(0, 6);
    return [
      ['Surprends-moi', ''], ['Ça monte', 'ça monte'], ['Tranquille', 'tranquille'], ['Plein de mashups', 'plein de mashups'],
      ...genres.map((g) => [g, g]),
    ];
  }

  async go(text) {
    const t = String(text ?? '').trim();
    this.ask.value = t;
    const playing = this.s.state === 'playing' || this.s.state === 'paused';
    this.app.preview.stop();
    this.goBtn.disabled = true;
    try {
      const ok = playing ? await this.s.changeVibe(t) : await this.s.start(t);
      if (ok === false && this.s.state === 'idle') toast(this.s.problem ?? 'Rien à jouer pour cette demande : il faut des morceaux analysés par Reboxed (BPM, tonalité).', { bad: true, ms: 7000 });
    } catch (err) { toast(`Le DJ n'a pas pu démarrer : ${err.message}`, { bad: true }); this.s.stop(); }
    this.goBtn.disabled = false;
    this.render();
  }

  async cover(id, img) {
    if (!this.art.has(id)) this.art.set(id, this.app.api.lib.artwork(id).catch(() => null));
    const src = await this.art.get(id);
    if (src && img.isConnected) { img.src = src; img.classList.add('ok'); }
  }

  render() {
    const s = this.s;
    const on = s.state === 'playing' || s.state === 'paused' || s.state === 'starting';
    this.el.classList.toggle('live', on);
    this.goBtn.textContent = on ? '↻ CHANGER DE VIBE' : '▶ LANCER LE DJ';
    this.chips.replaceChildren(...this.chipList().map(([label, text]) => h('button.dj-chip', { onclick: () => this.go(text) }, label)));
    if (!on) {
      this.stage.replaceChildren(h('div.dj-hero', {},
        h('img.dj-hero-logo', { src: 'assets/logo.svg', alt: '' }),
        h('h1', {}, 'Ton DJ, avec ta collection'),
        h('p', {}, 'Dis-lui ce que tu veux ou choisis une vibe. Il choisit les morceaux, les mixe sur le temps, pose une voix sur une autre quand elles collent, et te parle entre deux titres.'),
        h('p.dim', {}, `${this.app.tracks.filter((t) => t.bpm && t.key).length} morceaux analysés · ${Object.keys(this.app.stemIds).length} avec stems pour les mashups`),
        this.app.tracks.length && this.app.tracks.every((t) => t.online === false) ? h('p.dj-warn', {}, 'Tes morceaux sont introuvables : le disque où ils sont n\'est pas branché. Branche-le puis ↻ COLLECTION.') : null));
      this.side.replaceChildren(h('div.dj-side-title', {}, 'À SUIVRE'), h('div.empty', {}, 'Lance le DJ : la suite s\'affiche ici, avec la transition prévue.'));
      return;
    }
    if (s.state === 'starting' || !s.cur) { this.stage.replaceChildren(h('div.dj-hero', {}, h('div.dj-wait'), h('p', {}, 'Le DJ prépare le premier morceau…'))); this.renderSide(); return; }
    const t = s.cur.track;
    const img = h('img.dj-art', { alt: '' });
    this.cover(t.id, img);
    this.posBar = h('div.dj-bar', {}, this.posFill = h('i'), this.posMark = h('b', { title: 'Transition prévue' }));
    this.posText = h('span.dj-time');
    this.lineEl = h('div.dj-line');
    const voiceBtn = h(`button.dj-btn${this.voice.enabled ? '.on' : ''}`, { title: 'La voix du DJ', onclick: () => { this.voice.enabled = !this.voice.enabled; if (!this.voice.enabled) this.voice.stop(); this.app.setCfg({ voice: this.voice.enabled }); this.render(); } }, this.voice.enabled ? '🎙 VOIX' : '🎙 MUET');
    this.stage.replaceChildren(h('div.dj-now', {},
      h('div.dj-artbox', {}, img, h('div.dj-art-fallback', {}, (t.title ?? '?').slice(0, 1))),
      h('div.dj-info', {},
        h('div.dj-vibe', {}, 'DJ · ', s.vibe ?? ''),
        h('div.dj-title', {}, t.title ?? ''),
        h('div.dj-artist', {}, t.artist ?? ''),
        h('div.dj-tags', {}, t.bpm ? h('span', {}, `${r1(t.bpm * (s.player.decks[s.cur.deck].rate ?? 1))} BPM`) : null, t.key ? h('span.key', {}, t.key) : null, t.genre ? h('span', {}, t.genre) : null, energyOf(t) != null ? h('span', { title: 'Énergie' }, `⚡ ${Math.round(energyOf(t) * 100)}`) : null),
        this.posBar, this.posText,
        h('div.dj-ctrls', {},
          h('button.dj-play', { title: s.state === 'paused' ? 'Reprendre' : 'Pause', onclick: () => (s.state === 'paused' ? s.resume() : s.pause()) }, s.state === 'paused' ? '▶' : '❚❚'),
          h('button.dj-btn', { title: 'Mixer le morceau suivant maintenant', onclick: () => s.skip(), disabled: !!s.next?.fired }, '⏭ PASSER'),
          voiceBtn,
          h('button.dj-btn', { title: 'Garder ce set : Reboxed le reçoit en playlist, avec ses transitions', onclick: () => this.keep() }, '★ GARDER CE SET'),
          h('button.dj-btn', { title: 'Arrêter le DJ', onclick: () => s.stop() }, '■')))),
    this.lineEl);
    this.renderLine(); this.renderPos(); this.renderSide();
  }

  renderLine() {
    if (!this.lineEl) return;
    this.lineEl.replaceChildren(...(this.line ? [h('span.dj-mic', {}, '🎙'), h('span', {}, this.line)] : []));
    this.lineEl.classList.toggle('show', !!this.line);
  }

  renderPos() {
    const s = this.s;
    if (!s.cur || !this.posFill?.isConnected) return;
    const d = s.player.decks[s.cur.deck];
    const len = s.cur.track.duration || d.length / 44100 || 1;
    const at = s.player.now(s.cur.deck);
    this.posFill.style.width = `${Math.min(100, (at / len) * 100)}%`;
    const exit = s.next?.plan?.outAt;
    this.posMark.style.display = exit ? '' : 'none';
    if (exit) this.posMark.style.left = `${(exit / len) * 100}%`;
    const left = exit ? exit - at : null;
    this.posText.textContent = `${fmt(at)} / ${fmt(len)}${s.next?.fired ? ' · transition en cours' : left != null && left > 0 ? ` · transition dans ${fmt(left)}` : ''}`;
  }

  renderSide() {
    const s = this.s;
    const items = s.queue.map((q, i) => {
      const plan = i === 0 ? (s.next?.plan ?? q.plan) : null;
      return h(`div.dj-q${i === 0 ? '.first' : ''}`, {},
        h('span.n', {}, i + 1),
        h('div.t', {}, h('b', {}, q.track.title), h('span', {}, q.track.artist ?? ''),
          h('small', {}, [q.track.bpm ? `${r1(q.track.bpm)} BPM` : '', q.track.key ?? '', ...(q.why ?? [])].filter(Boolean).join(' · '))),
        plan ? h(`span.dj-style${plan.style === 'mashup' ? '.mash' : ''}`, { title: (plan.why ?? []).join(' · ') }, STYLE[plan.style] ?? plan.style) : null);
    });
    const hist = s.played.slice(0, -1).slice(-8).reverse().map((id) => { const t = this.app.byId.get(id); return t ? h('div.dj-h', {}, h('b', {}, t.title), h('span', {}, t.artist ?? '')) : null; });
    this.side.replaceChildren(...[
      h('div.dj-side-title', {}, 'À SUIVRE'),
      ...(items.length ? items : [h('div.empty', {}, s.state === 'starting' ? '…' : 'Le DJ cherche la suite…')]),
      hist.length ? h('div.dj-side-title', {}, 'DÉJÀ JOUÉ') : null, ...hist].filter(Boolean)); // null would show as text
  }

  async keep() {
    const ids = this.s.asSet();
    if (ids.length < 2) { toast('Laisse jouer au moins deux morceaux.'); return; }
    const d = new Date();
    const name = `DJ · ${this.s.vibe ?? ''} · ${d.toLocaleDateString('fr-FR')} ${d.getHours()}h${String(d.getMinutes()).padStart(2, '0')}`;
    const set = await this.app.saveDjSet(name, ids, this.s.plans);
    if (set) toast(`Set « ${set.name} » gardé : Reboxed le reçoit en playlist (dossier Remashed).`);
  }
}
