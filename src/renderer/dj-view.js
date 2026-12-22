// The DJ screen: ask for something (or tap a vibe), it plays. What plays now, what the DJ says, what
// comes next and how it will get there; a part skipped by hand, Passer, pause, the voice, and the set
// kept for Reboxed.
import { h, toast } from './dom.js';
import { DjWave } from './dj-wave.js';
import { energyOf } from '../shared/dj.js';
import { kindName } from '../shared/mix.js';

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
    session.addEventListener('notice', (e) => toast(e.detail, { bad: true, ms: 9000 }));
    this.wave = new DjWave({ landing: (t) => session.landing(t), jump: (t) => this.jump(t) });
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

  /** Skip a part of the track: a time (a click on the waveform), 'block' or 'mix'. */
  jump(want) {
    if (this.s.jump(want)) return;
    const n = this.s.next;
    if (n?.fired) toast('La transition est déjà en cours'); else if (!n) toast('Le DJ prépare encore la suite'); else if (want === 'mix' || want === 'block') toast('La transition arrive, il n\'y a plus rien à sauter');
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
    this.posText = h('span.dj-time');
    this.blockBtn = h('button.dj-btn', { title: 'Avancer d\'un bloc de 32 temps (touche →). La transition reste où elle est prévue.', onclick: () => this.jump('block') }, '» +32 TEMPS');
    this.mixBtn = h('button.dj-btn', { title: 'Sauter jusqu\'à la transition prévue, sur le temps (touche Maj + →)', onclick: () => this.jump('mix') }, '⇥ À LA TRANSITION');
    this.passBtn = h('button.dj-btn', { title: 'Mixer le morceau suivant dès le prochain bloc', onclick: () => { s.skip(); this.renderPos(); } }, '⏭ PASSER');
    this.lineEl = h('div.dj-line');
    const voiceBtn = h(`button.dj-btn${this.voice.enabled ? '.on' : ''}`, { title: 'La voix du DJ', onclick: () => { this.voice.enabled = !this.voice.enabled; if (!this.voice.enabled) this.voice.stop(); this.app.setCfg({ voice: this.voice.enabled }); this.render(); } }, this.voice.enabled ? '🎙 VOIX' : '🎙 MUET');
    this.stage.replaceChildren(h('div.dj-now', {},
      h('div.dj-artbox', {}, img, h('div.dj-art-fallback', {}, (t.title ?? '?').slice(0, 1))),
      h('div.dj-info', {},
        h('div.dj-vibe', {}, 'DJ · ', s.vibe ?? ''),
        h('div.dj-title', {}, t.title ?? ''),
        h('div.dj-artist', {}, t.artist ?? ''),
        h('div.dj-tags', {}, t.bpm ? h('span', {}, `${r1(t.bpm * (s.player.decks[s.cur.deck].rate ?? 1))} BPM`) : null, t.key ? h('span.key', {}, t.key) : null, t.genre ? h('span', {}, t.genre) : null, energyOf(t) != null ? h('span', { title: 'Énergie' }, `⚡ ${Math.round(energyOf(t) * 100)}`) : null),
        h('div.dj-ctrls', {},
          h('button.dj-play', { title: s.state === 'paused' ? 'Reprendre' : 'Pause', onclick: () => (s.state === 'paused' ? s.resume() : s.pause()) }, s.state === 'paused' ? '▶' : '❚❚'),
          this.blockBtn, this.mixBtn, this.passBtn),
        h('div.dj-ctrls.small', {},
          voiceBtn,
          h('button.dj-btn', { title: 'Garder ce set : Reboxed le reçoit en playlist, avec ses transitions', onclick: () => this.keep() }, '★ GARDER CE SET'),
          h('button.dj-btn', { title: 'Arrêter le DJ', onclick: () => s.stop() }, '■')))),
    h('div.dj-track', {}, this.wave.el, this.posText),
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
    if (!s.cur || !this.posText?.isConnected) return;
    const d = s.player.decks[s.cur.deck]; const { next } = s;
    const len = d.length / 44100 || s.cur.track.duration || 1;
    const at = s.player.now(s.cur.deck); const plan = next?.plan ?? null; const fired = !!next?.fired;
    this.wave.show(s.cur.S, len, { at, plan, fired, name: kindName(plan?.kind) ?? '' });
    const left = plan ? (plan.outAt - at) / (d.rate || 1) : null;
    this.posText.textContent = `${fmt(at)} / ${fmt(len)} · ${fired ? 'transition en cours' : left == null ? 'le DJ prépare la suite…' : `transition dans ${fmt(Math.max(0, left))}`}`;
    this.blockBtn.disabled = !s.landing('block'); this.mixBtn.disabled = !s.landing('mix');
    this.passBtn.disabled = fired || s.hurry; this.passBtn.textContent = s.hurry && !fired ? '⏭ AU PROCHAIN BLOC…' : '⏭ PASSER';
  }

  renderSide() {
    const s = this.s;
    const items = s.queue.map((q, i) => {
      const plan = i === 0 ? (s.next?.plan ?? q.plan) : null;
      return h(`div.dj-q${i === 0 ? '.first' : ''}`, {},
        h('span.n', {}, i + 1),
        h('div.t', {}, h('b', {}, q.track.title), h('span', {}, q.track.artist ?? ''),
          h('small', {}, [q.track.bpm ? `${r1(q.track.bpm)} BPM` : '', q.track.key ?? '', ...(q.why ?? [])].filter(Boolean).join(' · '))),
        plan ? h(`span.dj-style${plan.kind === 'mashup' ? '.mash' : ''}`, { title: (plan.why ?? []).join(' · ') }, kindName(plan.kind)) : null);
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
