// Remashed: prepare a set for Reboxed — the order, each transition and mashups (the vocals of one track
// over the instrumental of another, from the stems Reboxed made on this computer), by hand or with AI
// (Gemini with your key, or your own agent through MCP). Saved sets go to Reboxed as playlists.
import { h, toast, modal } from './dom.js';
import { Preview } from './audio.js';
import { automixPrompt, parseAutomixPlan, mixPoints, STYLES, MASHUP_STYLES } from '../shared/automix-ai.js';
import { keyShift, tempoChange, vocalClash, vocalEntries, suggestMashups, mashupFit, mashupEntry, promptExtra } from '../shared/remash.js';
import { compatibleKeys } from '../shared/keys.js';
import { playIntro } from './intro.js';
import { DjPlayer } from './dj-player.js';
import { DjVoice } from './dj-voice.js';
import { DjSession } from './dj-session.js';
import { DjView } from './dj-view.js';
import { kickAt } from '../shared/beats.js';

const rm = window.rm;
const STYLE_NAMES = { fade: 'Fondu', bass_swap: 'Bass swap', filter: 'Filtre', cut: 'Cut', mashup: '✦ Mashup' };
const BEATS = [4, 8, 16, 32, 64];
const fmtTime = (s) => (s == null ? '—' : `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`);
const r1 = (x) => Math.round(x * 10) / 10;
const CFG_KEY = 'remashed.cfg';
const UPDATE_EVERY = 30 * 60 * 1000;
const newId = () => `set-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

class App {
  constructor() {
    this.tracks = []; this.byId = new Map(); this.playlists = []; this.stemIds = {};
    this.details = new Map(); // id -> {analysis, stems}
    this.sets = [];
    this.view = 'stems'; this.query = '';
    this.set = this.emptySet();
    this.dirty = false;
    this.focusId = null; // the track whose instrumental the mashup lab fills
    this.preview = new Preview(rm);
    this.preview.onChange = () => this.renderSet();
    this.preview.beforePlay = () => this.dj?.pause();
    this.cfg = { intro: true, checkUpdates: true, tab: 'dj', voice: true, talk: 'often', mashups: 'auto', deezer: true, voiceName: null, ...JSON.parse(localStorage.getItem(CFG_KEY) || '{}') };
    this.api = rm;
    // the DJ: its decks, its voice, the session (what plays, what comes next)
    this.djPlayer = new DjPlayer(rm);
    this.voice = new DjVoice(this.djPlayer, rm);
    this.dj = new DjSession(this, this.djPlayer, this.voice);
    this.applyDjCfg();
    this.update = null; this.version = '';
  }

  setCfg(c) { Object.assign(this.cfg, c); localStorage.setItem(CFG_KEY, JSON.stringify(this.cfg)); this.applyDjCfg(); }

  applyDjCfg() {
    if (!this.dj) return;
    this.voice.enabled = this.cfg.voice !== false; this.voice.voiceName = this.cfg.voiceName; this.voice.rate = 0;
    if (!new URLSearchParams(location.search).has('smoke')) setTimeout(() => this.voice.load(), 3000); // the voices for Paramètres, after the launch
    this.dj.talk = this.cfg.talk; this.dj.deezer = this.cfg.deezer !== false;
    this.dj.mashPref = this.cfg.mashups === 'more' ? 'more' : this.cfg.mashups === 'none' ? 'none' : null;
  }

  /** DJ or workshop (ATELIER: the set made by hand, the mashup lab). */
  showTab(tab) {
    this.tab = tab; this.setCfg({ tab });
    this.djTab.classList.toggle('on', tab === 'dj'); this.workTab.classList.toggle('on', tab !== 'dj');
    this.djView.el.hidden = tab !== 'dj'; this.mainEl.hidden = tab === 'dj';
    for (const b of this.workOnly) b.hidden = tab === 'dj';
    if (tab === 'dj') this.djView.render();
  }

  /** A set from the DJ (played, then what was coming), its transitions as the DJ played them. */
  async saveDjSet(name, ids, plans = {}) {
    ids = ids.filter((id) => this.byId.has(id));
    await this.need(ids);
    const transitions = {};
    for (let i = 0; i + 1 < ids.length; i++) { const k = `${ids[i]}>${ids[i + 1]}`; transitions[k] = plans[k] ?? this.defaultTransition(ids[i], ids[i + 1]); }
    const saved = await rm.sets.save({ id: newId(), name, created: Date.now(), trackIds: ids, transitions });
    await this.refreshSets();
    return saved;
  }

  emptySet() { return { id: newId(), name: 'Nouveau set', created: Date.now(), trackIds: [], transitions: {} }; }

  async start() {
    const smoke = new URLSearchParams(location.search).has('smoke');
    if (!smoke && this.cfg.intro) playIntro({ word: ['re', 'mash', 'ed'] });
    this.build();
    rm.info().then((i) => { this.version = i.version; this.paintVersion(); });
    if (!smoke && this.cfg.checkUpdates) { this.checkUpdate(); setInterval(() => { if (!this.update?.newer) this.checkUpdate(); }, UPDATE_EVERY); }
    await this.loadLibrary();
    this.sets = await rm.sets.list().catch(() => []);
    this.renderTree();
    rm.onRpc((m) => this.rpc(m));
    window.addEventListener('keydown', (e) => { if (e.ctrlKey && e.key.toLowerCase() === 's') { e.preventDefault(); this.save(); } if (e.key === 'Escape') this.preview.stop();
      const on = document.activeElement?.tagName ?? ''; if (this.tab !== 'dj' || /^(INPUT|SELECT|TEXTAREA)$/.test(on)) return;
      if (e.code === 'Space' && on !== 'BUTTON') { e.preventDefault(); if (this.dj.state === 'paused') this.dj.resume(); else this.dj.pause(); }
      if (e.code === 'ArrowRight' && this.dj.state === 'playing') { e.preventDefault(); this.djView.jump(e.shiftKey ? 'mix' : 'block'); } });
    window.addEventListener('focus', () => this.refreshSets());
    if (new URLSearchParams(location.search).has('smoke')) this.smoke();
    if (new URLSearchParams(location.search).has('djtest')) this.djTest();
  }

  // ---------------------------------------------------------------- data
  async loadLibrary() {
    const r = await rm.lib.load();
    this.found = r.found; this.dbDir = r.databaseDir;
    this.tracks = r.tracks; this.byId = new Map(r.tracks.map((t) => [t.id, t])); this.playlists = r.playlists; this.stemIds = r.stems ?? {};
    this.details.clear();
    const n = Object.keys(this.stemIds).length;
    this.collEl.className = `coll${r.found ? '' : ' bad'}`;
    this.collEl.replaceChildren(...[...(r.found
      ? [h('span', {}, 'Collection Reboxed : '), h('b', {}, `${r.tracks.length} morceaux`), h('span', {}, ' · '), h('b', {}, `${n} avec stems`),
        r.stemsRootOk ? null : h('span', { style: { color: 'var(--yellow)' } }, ` · dossier des stems introuvable (${r.stemsRoot}) : branche son disque puis ↻ COLLECTION`),
        r.tracks.some((t) => t.online === false) ? h('span', { style: { color: 'var(--yellow)' } }, ` · ${r.tracks.filter((t) => t.online === false).length} morceaux introuvables (disque débranché ?)`) : null]
      : [h('span', {}, 'Collection Reboxed introuvable : ouvre Reboxed une fois sur cet ordinateur.')])].filter(Boolean)); // null would show as text
    this.renderTree(); this.renderList(); this.renderSet(); this.djView?.render();
  }

  async refreshSets() { this.sets = await rm.sets.list().catch(() => this.sets); this.renderTree(); }

  /** Analyses and stems of these tracks (once each). */
  async need(ids) {
    const missing = [...new Set(ids)].filter((id) => !this.details.has(id) && this.byId.has(id));
    for (let i = 0; i < missing.length; i += 100) Object.entries(await rm.lib.details(missing.slice(i, i + 100))).forEach(([id, d]) => this.details.set(id, d));
    return ids.map((id) => this.details.get(id));
  }

  vocals(id) { return this.details.get(id)?.stems?.vocals ?? null; }
  hasStems(id) { return !!this.stemIds[id] || !!this.details.get(id)?.stems; }
  playable(id) { return !!this.details.get(id)?.stems?.playable; }
  /** A track with Reboxed's analysis merged in (its grid is the analysed one when the tags had none). */
  full(id) { const t = this.byId.get(id); const a = this.details.get(id)?.analysis; return t ? { ...t, beatgrid: t.beatgrid ?? a?.beatgrid ?? null } : null; }
  phrases(id) { return this.details.get(id)?.analysis?.phrases ?? []; }

  listTracks() {
    let ids;
    if (this.view === 'all') ids = this.tracks.map((t) => t.id);
    else if (this.view === 'stems') ids = this.tracks.filter((t) => this.stemIds[t.id]).map((t) => t.id);
    else ids = findNode(this.playlists, this.view)?.trackIds ?? [];
    const q = this.query.trim().toLowerCase();
    let list = ids.map((id) => this.byId.get(id)).filter(Boolean);
    if (q) list = list.filter((t) => `${t.title} ${t.artist} ${t.genre ?? ''}`.toLowerCase().includes(q));
    return list;
  }

  // ---------------------------------------------------------------- the set
  pairKey(i) { return `${this.set.trackIds[i]}>${this.set.trackIds[i + 1]}`; }

  /** A transition for each pair: kept when the pair stays together, else a default one. */
  fillTransitions() {
    const old = this.set.transitions; const out = {};
    for (let i = 0; i + 1 < this.set.trackIds.length; i++) {
      const k = this.pairKey(i);
      out[k] = old[k] ?? this.defaultTransition(this.set.trackIds[i], this.set.trackIds[i + 1]);
    }
    this.set.transitions = out;
  }

  defaultTransition(a, b) {
    const ta = this.full(a); const tb = this.full(b);
    if (!ta || !tb) return { outAt: null, inAt: null, beats: 16, style: 'fade' };
    const pa = mixPoints(ta, this.phrases(a)); const pb = mixPoints(tb, this.phrases(b));
    const out = pa.out.find((p) => /last 32-beat/.test(p.what)) ?? pa.out.at(-1);
    return { outAt: out?.at ?? null, inAt: pb.in[0]?.at ?? 0, beats: 32, style: 'fade' };
  }

  changed() { this.dirty = true; this.saveBtn.classList.add('dirty'); this.renderSet(); this.renderList(); this.renderLab(); }

  async addToSet(id, at = this.set.trackIds.length) {
    if (!this.byId.has(id)) return;
    await this.need([id, ...this.set.trackIds]);
    this.set.trackIds.splice(at, 0, id);
    this.fillTransitions();
    this.focusId ??= id;
    this.changed();
  }

  removeAt(i) { this.set.trackIds.splice(i, 1); this.fillTransitions(); this.changed(); }
  move(i, d) {
    const j = i + d; const ids = this.set.trackIds;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]]; this.fillTransitions(); this.changed();
  }

  /** Put b's vocals over a's instrumental: b right after a, the transition a mashup on b's first vocals. */
  async useMashup(a, b) {
    await this.need([a, b]);
    const ids = this.set.trackIds;
    if (!ids.includes(a)) ids.push(a);
    const ia = ids.indexOf(a);
    const ib = ids.indexOf(b);
    if (ib >= 0) ids.splice(ib, 1);
    ids.splice(ids.indexOf(a) + 1, 0, b);
    this.fillTransitions();
    const tr = this.set.transitions[`${a}>${b}`];
    const entry = mashupEntry(this.full(b), this.vocals(b)); // its longest sung part (the chorus, mostly)
    Object.assign(tr, { style: 'mashup', beats: entry && entry.bars >= 16 ? 64 : 32, inAt: entry?.at ?? tr.inAt, why: 'mashup choisi dans le labo' });
    this.focusId = a;
    this.changed();
    return ia;
  }

  /** Check a transition: mashup only with stems on both sides. */
  checkTransition(a, b, tr) {
    if (tr.style === 'mashup' && !(this.playable(a) && this.playable(b))) { tr.style = 'fade'; tr.why = `${tr.why ? `${tr.why} · ` : ''}mashup impossible : stems manquants`; }
    return tr;
  }

  // ---------------------------------------------------------------- AI
  /** The request for the AI (Gemini, or your agent through MCP). */
  async planRequest(keepOrder = this.keepOrder) {
    const ids = this.set.trackIds;
    if (ids.length < 2) throw new Error('Mets au moins 2 morceaux dans le set');
    await this.need(ids);
    const tracks = ids.map((id) => this.full(id));
    const vocals = ids.map((id) => (this.playable(id) ? this.vocals(id) ?? [] : null));
    const analyses = ids.map((id) => ({ phrases: this.phrases(id) }));
    const anyMash = vocals.filter(Boolean).length >= 2;
    const styles = anyMash ? MASHUP_STYLES : STYLES;
    const prompt = automixPrompt(tracks, { keepOrder, analyses, styles, extra: anyMash ? promptExtra(tracks, vocals) : [] });
    return { prompt, tracks, vocals, analyses, styles };
  }

  /** Apply the AI's answer (JSON text) to the set. */
  async applyPlan(text, keepOrder = this.keepOrder) {
    const { tracks, vocals, analyses, styles } = await this.planRequest(keepOrder);
    const extraIn = tracks.map((t, i) => vocalEntries(t, vocals[i]));
    const plan = parseAutomixPlan(text, tracks, { keepOrder, beats: 32, analyses, styles, extraIn });
    if (!plan.understood) throw new Error("La réponse de l'IA n'est pas lisible");
    const ids = plan.order.map((i) => tracks[i].id);
    const transitions = {};
    for (const [k, v] of plan.transitions) {
      const [ia, ib] = k.split('>').map(Number);
      const a = tracks[ia].id; const b = tracks[ib].id;
      const def = this.defaultTransition(a, b);
      transitions[`${a}>${b}`] = this.checkTransition(a, b, { outAt: v.outAt ?? def.outAt, inAt: v.inAt ?? def.inAt, beats: v.beats, style: v.style, why: v.why });
    }
    this.set.trackIds = ids; this.set.transitions = transitions;
    this.fillTransitions();
    this.changed();
    const n = Object.values(transitions).filter((t) => t.style === 'mashup').length;
    return { transitions: Object.keys(transitions).length, mashups: n };
  }

  get aiMode() { return localStorage.getItem('ai.mode') ?? 'gemini'; }
  get keepOrder() { return localStorage.getItem('ai.keepOrder') === '1'; }

  async prepareWithAi() {
    if (this.set.trackIds.length < 2) { toast('Mets au moins 2 morceaux dans le set (double-clic dans la liste)'); return; }
    if (this.aiMode === 'mcp') { this.aiDialog(); return; }
    const st = await rm.ai.status();
    if (!st.hasKey) { this.aiDialog(); return; }
    this.busy("L'IA prépare le set…");
    try {
      const { prompt } = await this.planRequest();
      const r = await this.applyPlan(await rm.ai.ask(prompt));
      toast(`Set préparé par Gemini : ${r.transitions} transition(s), dont ${r.mashups} mashup(s)`, { ms: 5000 });
    } catch (err) { toast(String(err.message ?? err), { bad: true, ms: 6000 }); } finally { this.busy(null); }
  }

  // ---------------------------------------------------------------- settings and updates
  settings() {
    const intro = h('input.intro-check', { type: 'checkbox', checked: this.cfg.intro });
    const auto = h('input', { type: 'checkbox', checked: this.cfg.checkUpdates });
    const u = this.update;
    const voiceOn = h('input', { type: 'checkbox', checked: this.cfg.voice !== false });
    const voices = this.voice.voices();
    const voiceSel = h('select', {}, h('option', { value: '' }, 'Automatique'), ...voices.map((v) => h('option', { value: v.name, selected: v.name === this.cfg.voiceName }, `${v.name} (${v.lang})`)));
    const talkSel = h('select', {}, ...[['often', 'À chaque morceau'], ['sometimes', 'De temps en temps'], ['off', 'Jamais (juste le texte)']].map(([v, l]) => h('option', { value: v, selected: this.cfg.talk === v }, l)));
    const mashSel = h('select', {}, ...[['auto', 'Quand ça colle vraiment'], ['more', 'Souvent'], ['none', 'Jamais']].map(([v, l]) => h('option', { value: v, selected: this.cfg.mashups === v }, l)));
    const deezer = h('input', { type: 'checkbox', checked: this.cfg.deezer !== false });
    const body = h('div.settings', {},
      h('h4', {}, 'DJ'),
      h('label.check', {}, voiceOn, ' La voix du DJ (voix de Windows, sans connexion)'),
      h('div.row', {}, h('span', {}, 'Voix'), voiceSel, h('button', { onclick: () => { const was = this.voice.voiceName; this.voice.voiceName = voiceSel.value || null; const en = this.voice.enabled; this.voice.enabled = true; this.voice.say('Salut, c\'est ton DJ Remashed.'); this.voice.enabled = en; this.voice.voiceName = was; } }, 'Écouter')),
      h('div.row', {}, h('span', {}, 'Il parle'), talkSel),
      h('div.row', {}, h('span', {}, 'Mashups'), mashSel),
      h('label.check', {}, deezer, ' Artistes proches via Deezer (gratuit, sans compte : seuls les noms d\'artistes sont envoyés)'),
      h('h4', {}, 'Apparence'),
      h('label.check', {}, intro, ' Animation au démarrage (le logo qui se dessine à l\'ouverture)'),
      h('h4', {}, 'IA'),
      h('div.row', {}, h('span', {}, 'Gemini (ta clé) ou ton agent (MCP)'), h('button', { onclick: () => this.aiDialog() }, 'Choisir l\'IA…')),
      h('h4', {}, 'Mises à jour'),
      h('div.row', {}, h('span', {}, `Remashed ${this.version}`), h('button.upd-btn', { onclick: () => this.updateClick() }, u?.newer ? `Installer ${u.latest}` : 'Chercher une mise à jour')),
      h('label.check', {}, auto, ' Chercher au démarrage (puis toutes les 30 minutes)'),
      h('h4', {}, 'Dossiers'),
      h('div.row', {}, h('span', {}, 'Les sets que Reboxed lit'), h('button', { onclick: () => rm.sets.openFolder() }, 'Ouvrir le dossier')));
    return modal('Paramètres', body, [{ label: 'Appliquer', primary: true, run: () => { this.setCfg({ intro: intro.checked, checkUpdates: auto.checked, voice: voiceOn.checked, voiceName: voiceSel.value || null, talk: talkSel.value, mashups: mashSel.value, deezer: deezer.checked }); this.djView?.render(); toast('Paramètres enregistrés'); } }]);
  }

  /** Ask GitHub for a newer Remashed. `manual`: say the result even when there is nothing new. */
  async checkUpdate(manual = false) {
    this.verBtn.disabled = true;
    const u = await rm.update.check().catch((err) => ({ error: err.message }));
    this.verBtn.disabled = false;
    this.update = u;
    this.paintVersion();
    if (manual) {
      if (u?.error) toast(`Vérification impossible : ${u.error}`, { bad: true });
      else if (u?.dev) toast('Version lancée depuis le code : les mises à jour viennent avec l\'appli installée');
      else if (!u?.newer) toast(`Remashed ${u?.current ?? ''} est à jour`);
    } else if (u?.newer) toast(`Remashed ${u.latest} est sorti : bouton MISE À JOUR en haut à droite`, { ms: 8000 });
    return u;
  }

  paintVersion() {
    const u = this.update;
    const v = u?.current ?? this.version ?? '';
    this.verBtn.classList.toggle('primary', !!u?.newer);
    this.verBtn.textContent = u?.newer ? `⤓ MISE À JOUR ${u.latest}` : `v${v}`;
    this.verBtn.title = u?.newer ? `Remashed ${u.latest} est sorti : le télécharger et l'installer (Remashed redémarre)` : 'Chercher une nouvelle version';
  }

  async updateClick() {
    const u = this.update?.newer ? this.update : await this.checkUpdate(true);
    if (!u?.newer) return;
    this.verBtn.disabled = true; this.verBtn.textContent = 'Téléchargement…';
    const off = rm.update.onProgress?.(([got, total] = []) => { if (total) this.verBtn.textContent = `Téléchargement ${Math.round((got / total) * 100)} %`; });
    try {
      const file = await rm.update.download(u.asset);
      this.verBtn.textContent = 'Installation…';
      await rm.update.install(file);
    } catch (err) { this.verBtn.disabled = false; this.paintVersion(); toast(`Mise à jour : ${err.message}`, { bad: true }); }
    off?.();
  }

  async aiDialog() {
    const st = await rm.ai.status();
    const info = await rm.mcp.info();
    let mode = this.aiMode;
    const keyIn = h('input', { type: 'password', placeholder: st.hasKey ? `clé enregistrée ${st.keyHint}` : 'clé API Gemini (aistudio.google.com)' });
    const keep = h('input', { type: 'checkbox', checked: this.keepOrder });
    const gem = h('div', {}, h('label', {}, 'Ta clé API Gemini (gardée chiffrée sur cet ordinateur)', keyIn),
      h('p', {}, 'Remashed envoie à Gemini ce qu\'un DJ lit à l\'écran : titres, BPM, tonalités, structure, où sont les voix. Jamais l\'audio.'));
    const mcp = h('div', {}, h('p', {}, 'Ton agent (Claude Code ou un autre client MCP) prépare le set à la place de Gemini. Ajoute Remashed une fois :'), h('code', {}, info.command),
      h('p', {}, 'Puis demande-lui par exemple : « Prépare mon set Remashed avec des mashups là où ça sonne bien ». Il lit le set, la même demande que Gemini, et applique son plan ici.'));
    const segG = h('button', { onclick: () => pick('gemini') }, 'Gemini'); const segM = h('button', { onclick: () => pick('mcp') }, 'Ton agent (MCP)');
    const pick = (m) => { mode = m; segG.classList.toggle('on', m === 'gemini'); segM.classList.toggle('on', m === 'mcp'); gem.hidden = m !== 'gemini'; mcp.hidden = m !== 'mcp'; };
    pick(mode);
    modal('IA du set', [h('div.seg', {}, segG, segM), gem, mcp, h('label', { style: { flexDirection: 'row', alignItems: 'center', gap: '8px' } }, keep, "Garder l'ordre du set (sinon l'IA le choisit)")], [
      { label: 'Enregistrer', primary: true, run: async () => {
        localStorage.setItem('ai.mode', mode); localStorage.setItem('ai.keepOrder', keep.checked ? '1' : '0');
        if (keyIn.value.trim()) { try { await rm.ai.configure({ key: keyIn.value.trim() }); } catch (err) { toast(err.message, { bad: true }); return false; } }
        this.renderBar();
        return true;
      } },
    ]);
  }

  // ---------------------------------------------------------------- saving
  async save() {
    if (!this.set.trackIds.length) { toast('Le set est vide'); return null; }
    this.set.name = this.nameIn.value.trim() || this.set.name;
    const saved = await rm.sets.save({ ...this.set, transitions: this.cleanTransitions() });
    this.set.created = saved.created;
    this.dirty = false; this.saveBtn.classList.remove('dirty');
    await this.refreshSets();
    toast(`« ${saved.name} » enregistré : Reboxed le reçoit dans le dossier Remashed (extension REMASHED), l'Automix joue ses transitions`, { ms: 5500 });
    return saved;
  }

  cleanTransitions() {
    const out = {};
    for (const [k, v] of Object.entries(this.set.transitions)) out[k] = { outAt: v.outAt, inAt: v.inAt, beats: v.beats, style: v.style, ...(v.why ? { why: v.why } : {}) };
    return out;
  }

  async openSet(s) {
    if (this.dirty && !confirm('Le set en cours a des changements non enregistrés. Continuer ?')) return;
    this.set = { id: s.id, name: s.name, created: s.created, trackIds: [...s.trackIds].filter((id) => this.byId.has(id)), transitions: structuredClone(s.transitions ?? {}) };
    await this.need(this.set.trackIds);
    this.fillTransitions();
    this.dirty = false; this.saveBtn.classList.remove('dirty');
    this.focusId = this.set.trackIds[0] ?? null;
    this.renderTree(); this.renderSet(); this.renderList(); this.renderLab();
  }

  newSet() {
    if (this.dirty && !confirm('Le set en cours a des changements non enregistrés. Continuer ?')) return;
    this.set = this.emptySet(); this.dirty = false; this.saveBtn.classList.remove('dirty');
    this.renderTree(); this.renderSet(); this.renderList(); this.renderLab();
  }

  async deleteSet() {
    if (!confirm(`Supprimer le set « ${this.set.name} » ? (La playlist déjà importée dans Reboxed reste.)`)) return;
    await rm.sets.remove(this.set.id);
    this.dirty = false; this.newSet(); await this.refreshSets();
  }

  // ---------------------------------------------------------------- UI
  build() {
    const gtoggle = (label, title, onclick, cls = '') => h(`button.gbtn${cls}`, { title, onclick }, label);
    this.collEl = h('span.coll');
    this.aiBtn = gtoggle('IA', "Choisir l'IA : Gemini (ta clé) ou ton agent (MCP)", () => this.aiDialog());
    this.prepBtn = gtoggle('✦ PRÉPARER AVEC L\'IA', "L'IA choisit l'ordre, les points d'entrée et de sortie, et les mashups", () => this.prepareWithAi(), '.ai');
    this.verBtn = h('button.gbtn.ver', { title: 'Chercher une nouvelle version', onclick: () => this.updateClick() }, 'v…');
    this.setBtn = gtoggle('PARAMÈTRES', 'Animation au démarrage, IA, mises à jour', () => this.settings());
    this.saveBtn = gtoggle('ENREGISTRER', 'Enregistrer le set (Ctrl+S) : Reboxed le reçoit en playlist', () => this.save(), '.primary');
    this.djTab = h('button.tab', { title: 'Le DJ joue ta collection pour toi', onclick: () => this.showTab('dj') }, 'DJ');
    this.workTab = h('button.tab', { title: 'Préparer un set à la main, le labo des mashups', onclick: () => this.showTab('work') }, 'ATELIER');
    const workGroup = h('div.ggroup', {}, this.aiBtn, this.prepBtn, this.saveBtn);
    this.workOnly = [workGroup];
    const bar = h('div.gbar', {},
      h('div.wordmark', {}, h('img', { src: 'assets/logo.svg', alt: '' }), h('span', {}, 're', h('b', {}, 'mash'), 'ed')),
      h('div.tabs', {}, this.djTab, this.workTab),
      this.collEl, h('div.spacer'),
      h('div.ggroup', {}, gtoggle('↻ COLLECTION', 'Relire la collection Reboxed', () => this.loadLibrary()), gtoggle('DOSSIER DES SETS', 'Ouvrir le dossier où Reboxed lit les sets', () => rm.sets.openFolder())),
      workGroup,
      h('div.ggroup', {}, this.setBtn, this.verBtn));
    this.treeEl = h('div.tree');
    this.searchIn = h('input', { type: 'search', placeholder: 'Chercher…', style: { flex: 1 }, oninput: (e) => { this.query = e.target.value; this.renderList(); } });
    this.countEl = h('span.count');
    this.listEl = h('div.tl');
    this.nameIn = h('input.set-name', { type: 'text', oninput: () => { this.set.name = this.nameIn.value; this.dirty = true; this.saveBtn.classList.add('dirty'); } });
    this.setInfo = h('span.count');
    this.setEl = h('div.set-body');
    this.labTitle = h('span.title');
    this.labEl = h('div.lab-list');
    this.statusEl = h('span');
    this.busyEl = h('span.busy');
    this.djView = new DjView(this, this.dj, this.voice);
    document.getElementById('app').replaceChildren(h('div.app', {}, bar, this.djView.el,
      this.mainEl = h('div.main', {},
        h('div.pane', {}, h('div.tools', {}, h('span.title', {}, 'Sources')), this.treeEl),
        h('div.pane', {}, h('div.tools', {}, this.searchIn, this.countEl), this.listEl),
        h('div.pane.set-pane', {},
          h('div.tools', {}, this.nameIn, this.setInfo,
            h('button.gbtn', { title: 'Nouveau set', onclick: () => this.newSet() }, '+ NOUVEAU'),
            h('button.gbtn', { title: 'Supprimer ce set', onclick: () => this.deleteSet() }, 'SUPPRIMER')),
          this.setEl,
          h('div.lab', {}, h('div.tools', {}, this.labTitle), this.labEl))),
      h('div.status', {}, this.statusEl, h('div.spacer'), this.busyEl, h('span', {}, 'Aperçu calé sur le temps, à la bonne tonalité (Master Tempo + KEY SYNC), comme dans Reboxed.'))));
    this.renderBar();
    this.showTab(this.cfg.tab === 'work' ? 'work' : 'dj');
  }

  renderBar() { this.aiBtn.textContent = this.aiMode === 'mcp' ? 'IA : TON AGENT (MCP)' : 'IA : GEMINI'; }
  busy(text) { this.busyEl.textContent = text ?? ''; this.prepBtn.disabled = !!text; }

  renderTree() {
    if (!this.treeEl) return;
    const item = (cls, ic, name, n, active, onclick) => h(`div.tree-item${cls}${active ? '.active' : ''}`, { onclick }, h('span.ic', {}, ic), h('span.nm', {}, name), n != null ? h('span.n', {}, n) : null);
    const nodes = [];
    nodes.push(h('div.tree-section', {}, h('span', {}, 'Sets Remashed'), h('button', { title: 'Nouveau set', onclick: () => this.newSet() }, '+')));
    for (const s of this.sets) nodes.push(item('.set', '◆', s.name, s.trackIds?.length ?? 0, s.id === this.set.id, () => this.openSet(s)));
    if (!this.sets.length) nodes.push(h('div.tree-item.dim', {}, h('span.nm', {}, 'Aucun set enregistré')));
    nodes.push(h('div.tree-section', {}, h('span', {}, 'Collection Reboxed')));
    nodes.push(item('', '♪', 'Tous les morceaux', this.tracks.length, this.view === 'all', () => { this.view = 'all'; this.renderTree(); this.renderList(); }));
    nodes.push(item('', '●', 'Avec stems', Object.keys(this.stemIds).length, this.view === 'stems', () => { this.view = 'stems'; this.renderTree(); this.renderList(); }));
    nodes.push(h('div.tree-section', {}, h('span', {}, 'Playlists Reboxed')));
    const walk = (list, depth) => {
      for (const n of list) {
        if (n.type === 'folder') { nodes.push(h('div.tree-item', { style: { paddingLeft: `${10 + depth * 12}px` } }, h('span.ic', {}, '▸'), h('span.nm', {}, n.name))); walk(n.children, depth + 1); } else {
          const el = item('', '≡', n.name, n.trackIds.length, this.view === n.id, () => { this.view = n.id; this.renderTree(); this.renderList(); });
          el.style.paddingLeft = `${10 + depth * 12}px`; nodes.push(el);
        }
      }
    };
    walk(this.playlists, 0);
    this.treeEl.replaceChildren(...nodes);
  }

  renderList() {
    if (!this.listEl) return;
    const list = this.listTracks();
    const inSet = new Set(this.set.trackIds);
    const focusKey = this.byId.get(this.focusId)?.key;
    const fits = new Set(focusKey ? compatibleKeys(focusKey) : []);
    this.countEl.textContent = `${list.length} morceau${list.length > 1 ? 'x' : ''}`;
    if (!list.length) { this.listEl.replaceChildren(h('div.empty', {}, this.found ? 'Rien ici. Les mashups demandent des stems : calcule-les dans Reboxed (clic droit sur un morceau).' : 'La collection Reboxed est introuvable.')); return; }
    const rows = list.slice(0, 1500).map((t) => h(`tr.trk${t.id === this.focusId ? '.sel' : ''}${inSet.has(t.id) ? '.inset' : ''}`, {
      ondblclick: () => this.addToSet(t.id), onclick: () => this.focus(t.id), title: 'Double-clic : ajouter au set · clic : voir ses mashups',
    },
    h('td', {}, h('button.add', { title: 'Ajouter au set', onclick: (e) => { e.stopPropagation(); this.addToSet(t.id); } }, '+')),
    h('td', {}, t.title ?? ''), h('td', {}, t.artist ?? ''), h('td.num', {}, t.bpm ? r1(t.bpm) : ''),
    h('td', {}, t.key ? h(`span.key${fits.has(t.key) && t.id !== this.focusId ? '.fit' : ''}`, {}, t.key) : ''),
    h('td', { style: { textAlign: 'center' } }, this.stemIds[t.id] ? h('span.stem-dot', { title: 'Stems prêts' }) : ''),
    h('td.num', {}, fmtTime(t.duration))));
    const head = h('tr', {}, h('th', { style: { width: '30px' } }), h('th', {}, 'Titre'), h('th', { style: { width: '28%' } }, 'Artiste'), h('th.num', { style: { width: '52px' } }, 'BPM'), h('th', { style: { width: '50px' } }, 'Ton.'), h('th', { style: { width: '44px' } }, 'Stems'), h('th.num', { style: { width: '48px' } }, 'Durée'));
    const scroll = this.listEl.scrollTop;
    this.listEl.replaceChildren(h('table', {}, h('thead', {}, head), h('tbody', {}, rows)));
    this.listEl.scrollTop = scroll;
  }

  async focus(id) {
    this.focusId = id;
    this.renderList();
    await this.renderLab();
  }

  renderSet() {
    if (!this.setEl) return;
    const ids = this.set.trackIds;
    if (document.activeElement !== this.nameIn) this.nameIn.value = this.set.name;
    const mash = Object.values(this.set.transitions).filter((t) => t.style === 'mashup').length;
    this.setInfo.textContent = `${ids.length} morceau${ids.length > 1 ? 'x' : ''} · ${mash} mashup${mash > 1 ? 's' : ''}`;
    if (!ids.length) {
      this.setEl.replaceChildren(h('div.empty', {}, 'Ton set est vide.', h('br'), 'Double-clique des morceaux dans la liste, ou choisis un mashup dans le labo en bas.', h('br'), "Puis ✦ PRÉPARER AVEC L'IA, ou règle chaque transition toi-même."));
      return;
    }
    const out = [];
    ids.forEach((id, i) => {
      const t = this.byId.get(id) ?? { title: '?', artist: '' };
      out.push(h(`div.card${id === this.focusId ? '.sel' : ''}`, { onclick: () => this.focus(id) },
        h('span.pos', {}, i + 1),
        h('div.t', {}, h('b', {}, t.title), h('span', {}, t.artist)),
        h('div.meta', {}, h('span', {}, t.bpm ? `${r1(t.bpm)} BPM` : ''), t.key ? h('span.key', {}, t.key) : null, this.hasStems(id) ? h('span.stem-dot', { title: 'Stems prêts' }) : null),
        h('div.ops', {},
          h('button.ibtn', { title: 'Monter', onclick: (e) => { e.stopPropagation(); this.move(i, -1); } }, '↑'),
          h('button.ibtn', { title: 'Descendre', onclick: (e) => { e.stopPropagation(); this.move(i, 1); } }, '↓'),
          h('button.ibtn', { title: 'Retirer du set', onclick: (e) => { e.stopPropagation(); this.removeAt(i); } }, '✕')),
        h('span')));
      if (i + 1 < ids.length) out.push(this.transitionEl(i));
    });
    const scroll = this.setEl.scrollTop;
    this.setEl.replaceChildren(...out);
    this.setEl.scrollTop = scroll;
  }

  transitionEl(i) {
    const a = this.set.trackIds[i]; const b = this.set.trackIds[i + 1];
    const key = `${a}>${b}`; const tr = this.set.transitions[key];
    const ta = this.full(a); const tb = this.full(b);
    const pa = mixPoints(ta, this.phrases(a)); const pb = mixPoints(tb, this.phrases(b));
    const ve = vocalEntries(tb, this.vocals(b));
    const opt = (p, cur) => h('option', { value: p.at, selected: cur != null && Math.abs(p.at - cur) < 0.01 }, `${fmtTime(p.at)}${p.bar ? ` · mes. ${p.bar}` : ''} · ${frWhat(p.what)}`);
    const withCur = (pts, cur) => (cur != null && !pts.some((p) => Math.abs(p.at - cur) < 0.01) ? [{ at: cur, what: 'point choisi' }, ...pts] : pts);
    const set = (patch) => { Object.assign(tr, patch); delete tr.why; this.checkTransition(a, b, tr); this.changed(); };
    const style = h('select.style', { onchange: (e) => set({ style: e.target.value }) }, ...Object.entries(STYLE_NAMES).map(([k, v]) => h('option', { value: k, selected: tr.style === k, disabled: k === 'mashup' && !(this.playable(a) && this.playable(b)) }, v)));
    const beats = h('select', { title: 'Durée du mélange', onchange: (e) => set({ beats: Number(e.target.value) }) }, ...BEATS.map((n) => h('option', { value: n, selected: tr.beats === n }, `${n} temps`)));
    const outSel = h('select', { title: 'Sortie du morceau qui part', onchange: (e) => set({ outAt: Number(e.target.value) }) }, ...withCur(pa.out, tr.outAt).map((p) => opt(p, tr.outAt)));
    const inPts = tr.style === 'mashup' ? [...ve.map((p) => ({ ...p, what: p.what })), ...pb.in] : [...pb.in, ...ve];
    const inSel = h('select', { title: 'Entrée du morceau qui arrive', onchange: (e) => set({ inAt: Number(e.target.value) }) }, ...withCur(inPts, tr.inAt).map((p) => opt(p, tr.inAt)));
    const playing = this.preview.playing === key;
    const play = h(`button.play${playing ? '.on' : ''}`, { title: 'Écouter la transition', onclick: async () => {
      if (playing) { this.preview.stop(); return; }
      try { await this.preview.play(key, ta, tb, tr, this.details.get(a), this.details.get(b)); } catch (err) { this.preview.stop(); toast(`Aperçu impossible : ${err.message}`, { bad: true }); }
    } }, playing ? '■ STOP' : '▶ ÉCOUTER');
    // badges: key, tempo, vocals heard together
    const badges = [];
    const ks = tr.style === 'mashup' ? keyShift(tb.key, ta.key) : null;
    if (tr.style === 'mashup') badges.push(ks ? h(`span.badge${ks.shift === 0 ? '.ok' : Math.abs(ks.shift) <= 2 ? '.warn' : '.bad'}`, { title: 'La voix du morceau qui arrive, réglée par KEY SYNC dans Reboxed' }, ks.shift === 0 ? `Ton. ${tb.key} sur ${ta.key} ✓` : `Voix ${ks.shift > 0 ? '+' : ''}${ks.shift} demi-ton${Math.abs(ks.shift) > 1 ? 's' : ''} (KEY SYNC)`) : h('span.badge.warn', {}, 'Tonalité inconnue'));
    else if (ta.key && tb.key) badges.push(h(`span.badge${compatibleKeys(ta.key).includes(tb.key) ? '.ok' : '.warn'}`, {}, `${ta.key} → ${tb.key}`));
    const tc = tempoChange(tb.bpm, ta.bpm);
    if (tc != null) badges.push(h(`span.badge${Math.abs(tc) <= 6 ? '.ok' : Math.abs(tc) <= 10 ? '.warn' : '.bad'}`, { title: 'Changement de tempo du morceau qui arrive' }, tc === 0 ? 'Même tempo' : `Tempo ${tc > 0 ? '+' : ''}${tc} %`));
    const clash = vocalClash(tr, ta, tb, this.vocals(a), this.vocals(b));
    if (clash != null) badges.push(clash > 2 ? h('span.badge.bad', { title: 'Les deux morceaux chantent en même temps pendant le mélange' }, `⚠ Deux voix ${Math.round(clash)} s`) : h('span.badge.ok', {}, tr.style === 'mashup' ? 'Voix de l\'un sur l\'instru de l\'autre' : 'Pas deux voix à la fois'));
    else if (!this.vocals(a) || !this.vocals(b)) badges.push(h('span.badge', { title: 'Les voix sont connues quand Reboxed a fait les stems' }, 'Voix inconnues (pas de stems)'));
    if (tr.style === 'mashup') { const f = mashupFit(ta, tb, this.vocals(a), this.vocals(b)); badges.push(f.ok ? h('span.badge.mash', {}, `Mashup ${f.score}/100`) : h('span.badge.bad', {}, `Mashup déconseillé : ${f.reasons.map(frReason).join(', ')}`)); }
    const strip = h('canvas.strip', { width: 600, height: 22 });
    requestAnimationFrame(() => drawStrip(strip, tr, ta, tb, this.vocals(a), this.vocals(b)));
    return h(`div.tr${tr.style === 'mashup' ? '.mashup' : ''}`, {},
      h('div.row', {}, style, beats, h('span.dim', {}, 'sortie'), outSel, h('span.dim', {}, 'entrée'), inSel, play),
      h('div.row', {}, ...badges),
      strip,
      tr.why ? h('div.why', {}, tr.why) : null);
  }

  async renderLab() {
    if (!this.labEl) return;
    const a = this.byId.get(this.focusId);
    if (!a) { this.labTitle.replaceChildren(h('b', {}, 'LABO MASHUP'), ' — clique un morceau pour voir quelles voix vont sur son instru'); this.labEl.replaceChildren(); return; }
    const scopeSel = h('select', { title: 'Où chercher les voix', style: { marginLeft: 'auto' }, onchange: (e) => { this.labScope = e.target.value; this.renderLab(); } },
      h('option', { value: 'all', selected: this.labScope !== 'list' }, 'Toute la collection'), h('option', { value: 'list', selected: this.labScope === 'list' }, 'La liste affichée'));
    this.labTitle.replaceChildren(h('b', {}, 'LABO MASHUP'), ` — les voix qui vont sur l'instru de « ${a.title} »`);
    this.labTitle.parentElement.replaceChildren(this.labTitle, scopeSel);
    const scope = this.labScope === 'list' ? new Set(this.listTracks().map((t) => t.id)) : null;
    const ids = Object.keys(this.stemIds).filter((id) => id !== a.id && (!scope || scope.has(id)));
    if (ids.some((id) => !this.details.has(id))) this.labEl.replaceChildren(h('div.empty', {}, `Lecture des voix de ${ids.length} morceaux avec stems… (la première fois seulement)`));
    await this.need([a.id, ...ids.slice(0, 600)]);
    if (this.focusId !== a.id) return;
    if (!this.playable(a.id)) { this.labEl.replaceChildren(h('div.empty', {}, 'Ce morceau n\'a pas encore de stems : calcule-les dans Reboxed pour en faire un mashup.')); return; }
    const cands = ids.filter((id) => this.playable(id)).map((id) => ({ track: this.full(id), vocals: this.vocals(id) ?? [] }));
    const list = suggestMashups(this.full(a.id), this.vocals(a.id), cands, 12);
    this.lastSuggestions = list;
    if (!list.length) { this.labEl.replaceChildren(h('div.empty', {}, 'Aucune voix ne colle : il faut au plus 2 demi-tons et 6 % de tempo d\'écart, et au moins 8 mesures chantées.')); return; }
    this.labEl.replaceChildren(...list.map((s) => h('div.sug', {},
      h('span.score', { style: { '--p': `${s.score}%` } }, s.score),
      h('div.t', { title: `Sa voix à partir de ${fmtTime(s.vocal.start)} (${s.vocal.bars} mesures chantées) sur l'instru de « ${a.title} »` }, `${s.track.title} — ${s.track.artist ?? ''}`, h('small', {}, s.reasons.map(frReason).join(' · '))),
      h('button.play', { title: 'Écouter ce mashup', onclick: async () => {
        const key = `lab:${a.id}>${s.track.id}`;
        if (this.preview.playing === key) { this.preview.stop(); return; }
        const tb = s.track; const entry = mashupEntry(tb, this.vocals(tb.id));
        const def = this.defaultTransition(a.id, tb.id);
        try { await this.preview.play(key, this.full(a.id), tb, { ...def, style: 'mashup', beats: 32, inAt: entry?.at ?? 0 }, this.details.get(a.id), this.details.get(tb.id)); } catch (err) { this.preview.stop(); toast(`Aperçu impossible : ${err.message}`, { bad: true }); }
      } }, '▶'),
      h('button.gbtn', { title: 'Mettre ce mashup dans le set, juste après', onclick: () => this.useMashup(a.id, s.track.id) }, 'UTILISER'))));
  }

  // ---------------------------------------------------------------- your AI agent (MCP)
  async rpc({ id, method, params }) {
    try { rm.rpcReply({ id, result: await this.tool(method, params ?? {}) }); } catch (err) { rm.rpcReply({ id, error: String(err.message ?? err) }); }
  }

  summary(id) { const t = this.byId.get(id); return t && { id, title: t.title, artist: t.artist, bpm: t.bpm ? r1(t.bpm) : null, key: t.key ?? '', stems: this.hasStems(id), seconds: Math.round(t.duration ?? 0) }; }

  async tool(name, p) {
    switch (name) {
      case 'get_set': {
        await this.need(this.set.trackIds);
        return {
          name: this.set.name, saved: !this.dirty,
          tracks: this.set.trackIds.map((id) => ({ ...this.summary(id), vocals: this.vocals(id)?.filter(([x, y]) => y - x >= 4).map(([x, y]) => `${r1(x)}-${r1(y)}s`) ?? null })),
          transitions: this.set.trackIds.slice(0, -1).map((a, i) => {
            const b = this.set.trackIds[i + 1]; const tr = this.set.transitions[`${a}>${b}`];
            return { from: a, to: b, ...tr, vocalClashSeconds: vocalClash(tr, this.full(a), this.full(b), this.vocals(a), this.vocals(b)) };
          }),
        };
      }
      case 'get_collection': {
        const walk = (list) => list.map((n) => (n.type === 'folder' ? { folder: n.name, children: walk(n.children) } : { id: n.id, playlist: n.name, tracks: n.trackIds.length }));
        return { tracks: this.tracks.length, withStems: Object.keys(this.stemIds).length, playlists: walk(this.playlists), sets: this.sets.map((s) => ({ id: s.id, name: s.name, tracks: s.trackIds.length })) };
      }
      case 'get_playlist': {
        const n = findNode(this.playlists, p.id); if (!n) throw new Error('Unknown playlist');
        return { name: n.name, tracks: n.trackIds.slice(0, 400).map((id) => this.summary(id)).filter(Boolean) };
      }
      case 'search_tracks': {
        const q = String(p.query ?? '').toLowerCase();
        return this.tracks.filter((t) => (!p.stems || this.stemIds[t.id]) && `${t.title} ${t.artist} ${t.genre ?? ''}`.toLowerCase().includes(q)).slice(0, 50).map((t) => this.summary(t.id));
      }
      case 'set_tracks': {
        const ids = (p.trackIds ?? []).filter((id) => this.byId.has(id));
        await this.need(ids);
        this.set.trackIds = ids; if (p.name) this.set.name = String(p.name);
        this.fillTransitions(); this.changed();
        return `Set: ${ids.length} tracks`;
      }
      case 'set_transition': {
        const k = `${p.from}>${p.to}`; const tr = this.set.transitions[k];
        if (!tr) throw new Error('These two tracks are not consecutive in the set');
        await this.need([p.from, p.to]);
        const point = (v, pts) => { if (v == null || v === '') return undefined; const f = pts.find((x) => x.id === v); return f ? f.at : Number.isFinite(Number(v)) ? Number(v) : undefined; };
        const ta = this.full(p.from); const tb = this.full(p.to);
        const outAt = point(p.out, mixPoints(ta, this.phrases(p.from)).out);
        const inAt = point(p.in, [...mixPoints(tb, this.phrases(p.to)).in, ...vocalEntries(tb, this.vocals(p.to))]);
        Object.assign(tr, { ...(p.style ? { style: p.style } : {}), ...(BEATS.includes(Number(p.beats)) ? { beats: Number(p.beats) } : {}), ...(outAt != null ? { outAt } : {}), ...(inAt != null ? { inAt } : {}), why: p.why ? String(p.why).slice(0, 160) : tr.why });
        this.checkTransition(p.from, p.to, tr); this.changed();
        return tr;
      }
      case 'suggest_mashups': {
        const a = this.full(p.trackId); if (!a) throw new Error('Unknown track');
        const pool = p.inSet ? this.set.trackIds : Object.keys(this.stemIds);
        await this.need([a.id, ...pool.slice(0, 600)]);
        const cands = pool.filter((id) => id !== a.id && this.playable(id)).map((id) => ({ track: this.full(id), vocals: this.vocals(id) ?? [] }));
        return suggestMashups(a, this.vocals(a.id), cands, 12).map((s) => ({ ...this.summary(s.track.id), score: s.score, reasons: s.reasons }));
      }
      case 'plan_request': return (await this.planRequest(p.keepOrder ?? this.keepOrder)).prompt;
      case 'apply_plan': return this.applyPlan(typeof p.plan === 'string' ? p.plan : JSON.stringify(p.plan), p.keepOrder ?? this.keepOrder);
      case 'save_set': { if (p.name) this.set.name = String(p.name); const s = await this.save(); return s ? `Saved "${s.name}": Reboxed brings it in as a playlist (folder Remashed)` : 'Nothing to save'; }
      default: throw new Error(`Unknown tool ${name}`);
    }
  }

  // ---------------------------------------------------------------- dev: the DJ on the real collection
  /** Plays with the real settings and skips by hand to each transition; records the sound, reports each one. */
  async djTest() {
    const { dj, djPlayer: player } = this; const mixes = []; const notices = []; const jumps = []; const long = []; const levels = []; const t0 = performance.now(); const now = () => Math.round((performance.now() - t0) / 100) / 10;
    new PerformanceObserver((l) => { for (const e of l.getEntries()) if (e.duration > 80) long.push([now(), Math.round(e.duration)]); }).observe({ entryTypes: ['longtask'] });
    this.debug = true; const { djtestVoice = false, djtestAsk = '', djtestSeconds: secs = 200 } = await rm.info(); this.setCfg({ voice: djtestVoice, deezer: false, mashups: 'auto' }); this.showTab('dj');
    await player.init(); await player.ctx.setSinkId({ type: 'none' }); // silent: only recorded
    const dest = player.ctx.createMediaStreamDestination(); player.out.connect(dest);
    const rec = new MediaRecorder(dest.stream, { mimeType: 'audio/webm;codecs=opus', audioBitsPerSecond: 192000 }); const chunks = []; rec.ondataavailable = (e) => chunks.push(e.data); rec.start(1000);
    const lv = setInterval(() => levels.push(Math.round(player.level() * 1000) / 1000), 250);
    // the kicks of both decks during a transition, read on the same audio frame: how far apart (ms)
    let gaps = []; const beatOf = (S, sec) => S.grid.indexAt(sec - kickAt(S.kicks, sec)) - S.profile.i0;
    player.addEventListener('pos', () => {
      const n = dj.next; if (!n?.fired || n.plan.free) return; const { A, B, line } = n.plan; const [da, db] = [player.decks[dj.cur.deck], player.decks[n.deck]]; if (!da.playing || !db.playing) return;
      const xa = beatOf(A, da.sec) - beatOf(A, line.a + kickAt(A.kicks, line.a)); const xb = beatOf(B, db.sec) - beatOf(B, line.b + kickAt(B.kicks, line.b)); gaps.push(((xa - xb) * 60000) / dj.bpmNow());
    });
    dj.addEventListener('notice', (e) => notices.push([now(), e.detail]));
    dj.addEventListener('change', (e) => {
      const n = dj.next;
      if (e.detail === 'mix') { const { plan: p } = n; gaps = []; mixes.push({ at: now(), from: dj.cur.track.genre, to: n.track.genre, kind: `${p.kind} ${p.pre}+${p.post}`, lines: [r1(p.line.a), r1(p.line.b)], parts: `${p.from} → ${p.into}`, rate: Math.round(p.rate * 1000) / 1000, bpm: [r1(p.A.bpm), r1(p.B.bpm)], keys: [dj.cur.track.key, n.track.key], lufs: [r1(dj.cur.S.lufs ?? 0), r1(n.S.lufs ?? 0)], score: p.score, titles: `${dj.cur.track.title} → ${n.track.title}` }); }
      if (e.detail === 'track') { const m = mixes.at(-1); if (m && gaps.length) m.gapMs = Math.round(Math.max(...gaps.map(Math.abs)) * 10) / 10; if (m) m.out = now(); }
      if (e.detail === 'track' || (e.detail === 'state' && dj.state === 'playing')) skipSoon();
    });
    // 6 s of each track, then straight to its transition, as a listener in a hurry would
    const skipSoon = () => { const { cur } = dj; let k = 0; const go = () => { if (dj.cur !== cur || dj.next?.fired || k++ > 40) return; const exit = dj.next?.plan.outAt; const at = player.now(cur.deck); const j = dj.next && dj.jump('mix'); if (j) jumps.push({ at: now(), from: r1(at), beats: j.beats, before: r1(exit - j.at) }); else setTimeout(go, 1000); }; setTimeout(go, 6000); };
    await new Promise((r) => setTimeout(r, 800)); await rm.devShot('idle.png');
    setTimeout(() => rm.devShot('playing.png'), 7000); setTimeout(() => { this.showTab('work'); setTimeout(() => { rm.devShot('atelier.png'); this.showTab('dj'); }, 800); }, 50000);
    player.timing = []; const ok = await dj.start(djtestAsk); const firstMs = Math.round(performance.now() - t0); const first = player.timing.slice();
    await new Promise((r) => setTimeout(r, secs * 1000));
    clearInterval(lv); rec.stop(); await new Promise((r) => setTimeout(r, 1500)); await rm.devWrite('dj.webm', await new Blob(chunks).arrayBuffer());
    // silence counts from the first sound on
    const silent = levels.slice(levels.findIndex((x) => x > 0.02)).filter((x) => x < 0.003).length; const info = { firstMs, first, mixes, notices, jumps, silentQuarterSeconds: silent, longTasks: long, played: dj.played.length, mem: Math.round((performance.memory?.usedJSHeapSize ?? 0) / 1e6) };
    await rm.devWrite('report.json', new TextEncoder().encode(JSON.stringify({ ...info, levels }, null, 1)).buffer);
    dj.stop(); rm.smokeDone({ steps: [{ name: 'DJ on the real collection', ok: ok && mixes.length >= 4 && silent < 8 && mixes.every((m) => !(m.gapMs > 5)), info: JSON.stringify(info) }] });
  }

  // ---------------------------------------------------------------- smoke (fake collection, made by the main process)
  async smoke() {
    const steps = [];
    const step = (name, ok, info = '') => steps.push({ name, ok: !!ok, info: String(info) });
    try {
      // the launch intro, the settings and the version button
      const intro = playIntro({ word: ['re', 'mash', 'ed'], ms: 60000 });
      await new Promise((r) => setTimeout(r, 250));
      const introOk = !!intro && intro.querySelector('.intro-logo')?.getAttribute('src') === 'assets/logo-anim.webp' && intro.textContent === 'remashed';
      intro?.dispatchEvent(new PointerEvent('pointerdown'));
      await new Promise((r) => setTimeout(r, 600));
      step('launch intro shows the logo, a click removes it', introOk && !document.querySelector('.intro'), `intro ${introOk}`);
      const dlg = this.settings();
      const texts = dlg.box.textContent;
      const settingsOk = /Animation au démarrage/.test(texts) && /Mises à jour/.test(texts) && !!dlg.box.querySelector('.upd-btn');
      dlg.box.querySelector('input.intro-check').checked = false;
      [...dlg.box.querySelectorAll('button')].find((b) => b.textContent === 'Appliquer').click();
      const introSaved = JSON.parse(localStorage.getItem(CFG_KEY) || '{}').intro === false;
      this.setCfg({ intro: true });
      const u = await this.checkUpdate();
      step('settings: launch animation saved, update button; version button in the top bar', settingsOk && introSaved && !document.querySelector('.overlay') && /^v\d/.test(this.verBtn.textContent) && u?.dev, `${this.verBtn.textContent} · saved ${introSaved}`);
      step('Reboxed collection read (tracks, playlists, which ones have stems)', this.tracks.length === 3 && Object.keys(this.stemIds).length === 2 && findNode(this.playlists, 'pl-2')?.trackIds.length === 3, `${this.tracks.length} tracks · ${Object.keys(this.stemIds).length} with stems`);
      for (const id of ['trk-a', 'trk-b', 'trk-c']) await this.addToSet(id);
      const vB = this.vocals('trk-b');
      step('set built, a transition for each pair, vocals known from the stems', this.set.trackIds.length === 3 && Object.keys(this.set.transitions).length === 2 && vB?.length === 1 && this.playable('trk-a') && !this.playable('trk-c'), JSON.stringify(Object.values(this.set.transitions)[0]));
      await this.focus('trk-a');
      const sug = this.lastSuggestions ?? [];
      step('mashup lab: vocals that fit the instrumental (no stems: not proposed)', sug[0]?.track.id === 'trk-b' && !sug.some((s) => s.track.id === 'trk-c') && this.labEl.querySelectorAll('.sug').length === sug.length, sug.map((s) => `${s.track.id} ${s.score}`).join(', '));
      await this.useMashup('trk-a', 'trk-b');
      const m = this.set.transitions['trk-a>trk-b'];
      const fadeClash = vocalClash({ ...m, style: 'fade' }, this.full('trk-a'), this.full('trk-b'), this.vocals('trk-a'), vB);
      step('mashup in the set: entry on the first vocals, no vocal clash; a fade is checked for clashes', m.style === 'mashup' && Math.abs(m.inAt - (8 * 60) / 152) < 0.01 && vocalClash(m, this.full('trk-a'), this.full('trk-b'), this.vocals('trk-a'), vB) === 0 && typeof fadeClash === 'number' && !!this.setEl.querySelector('.tr.mashup'), `inAt ${m.inAt} · fade clash ${fadeClash}`);
      // AI plan (the same path as Gemini's answer): a mashup b over a, a cut c; a mashup onto a track without stems is refused
      const req = await this.planRequest(true);
      const answer = JSON.stringify({ order: [0, 1, 2], transitions: [{ from: 0, to: 1, out: 'o1', in: 'v1', beats: 32, style: 'mashup', why: 'keys fit' }, { from: 1, to: 2, beats: 16, style: 'mashup', why: 'try' }] });
      const r = await this.applyPlan(answer, true);
      const t2 = this.set.transitions['trk-b>trk-c'];
      step('AI plan applied (mashup kept where both have stems, refused elsewhere)', /mashup/.test(req.prompt) && /Vocals of each track/.test(req.prompt) && r.mashups === 1 && this.set.transitions['trk-a>trk-b'].style === 'mashup' && t2.style === 'fade' && /stems manquants/.test(t2.why), `${req.prompt.length} chars · ${JSON.stringify(r)} · ${t2.why}`);
      for (const p of [this.preview.player, this.djPlayer]) { await p.init(); await p.ctx.setSinkId({ type: 'none' }); } // nothing is heard on this computer
      const len = await this.preview.play('smoke', this.full('trk-a'), this.full('trk-b'), this.set.transitions['trk-a>trk-b'], this.details.get('trk-a'), this.details.get('trk-b'));
      await new Promise((res) => setTimeout(res, 700));
      const pd = this.preview.player.decks;
      const lvl = this.preview.player.level();
      const playing = this.preview.ctx?.state === 'running' && pd[0].playing && pd[0].layers?.join() === 'inst,vox' && pd[1].layers?.join() === 'inst,vox' && lvl > 0.005;
      const layersInfo = `${pd[0].layers} / ${pd[1].layers}`;
      this.preview.stop();
      step('mashup preview plays from the stems on the DJ decks (instrumental of one, vocals of the other, beat-matched, in key)', playing && len > 10, `layers ${layersInfo} · level ${lvl.toFixed(3)} · ${r1(len)} s`);
      // the DJ: a request, the first track plays, the next one is planned; a jump by hand, a mashup, Passer, the set kept
      this.showTab('dj'); const { dj, djPlayer: player } = this; const all = this.tracks; this.tracks = all.filter((t) => t.id !== 'trk-c'); // the two with stems
      dj.deezer = false; this.voice.enabled = false; Object.assign(dj, { minPlay: 10, maxPlay: 60, target: 28, margin: 2, minDur: 10 });
      const wait = (what, ms) => new Promise((res) => { const on = (e) => { if (e.detail === what) { dj.removeEventListener('change', on); clearTimeout(t); res(true); } }; const t = setTimeout(() => { dj.removeEventListener('change', on); res(false); }, ms); dj.addEventListener('change', on); });
      const started = await dj.start('Smoke One, plein de mashups'); for (let k = 0; k < 100 && !dj.next; k++) await new Promise((res) => setTimeout(res, 100));
      const first = dj.cur?.track; const plan = dj.next?.plan; const lvlDj = player.level();
      step('DJ: a request starts the music, the next track and its transition are planned on the blocks', started && dj.state === 'playing' && first?.id === 'trk-a' && dj.queue.length >= 1 && !!plan && lvlDj > 0.005 && this.djView.el.textContent.includes(first.title) && onLine(plan.A, plan.line.a) && onLine(plan.B, plan.line.b),
        `${first?.title} → ${dj.next?.track.title} (${plan?.kind}, ${r1(plan?.line.a ?? -1)} s → ${r1(plan?.line.b ?? -1)} s) · level ${lvlDj.toFixed(3)}`);
      // a part skipped: whole beats, the transition stays where it was
      const { deck } = dj.cur; const waiting = dj.next.id; const [p0, c0] = [player.now(deck), player.ctx.currentTime]; const jumped = !this.djView.mixBtn.disabled && dj.jump('mix');
      await new Promise((res) => setTimeout(res, 900));
      const moved = player.now(deck) - p0 - (player.ctx.currentTime - c0); const beat = 60 / dj.cur.S.bpm;
      step('DJ: a part of the track skipped by hand, in whole beats, up to the planned transition (which does not move)', !!jumped && jumped.beats >= 16 && Math.abs(moved - jumped.beats * beat) < 0.02 && jumped.at < plan.outAt && plan.outAt - jumped.at < 20 * beat && (dj.next.id === waiting && dj.next.plan === plan),
        `${jumped?.beats} beats (${r1(moved)} s), lands ${r1(plan.outAt - (jumped?.at ?? 0))} s before the transition`);
      const gaps = []; const beatOf = (S, sec) => S.grid.indexAt(sec - kickAt(S.kicks, sec)); // both tracks' beats, read on the same audio frame
      const onPos = () => { const n = dj.next; if (!n?.fired) return; const [xa, xb] = [beatOf(n.plan.A, player.decks[deck].sec), beatOf(n.plan.B, player.decks[n.deck].sec)]; const d = (((xa - xb) % 1) + 1.5) % 1 - 0.5; gaps.push(Math.abs(d) * beat * 1000); };
      player.addEventListener('pos', onPos);
      const mixing = await wait('mix', 12000); const stems = player.decks.map((d) => d.layers?.join()).join(' / '); const lvlMix = (await new Promise((res) => setTimeout(res, 2000)), player.level());
      const t0 = performance.now(); const ok = await wait('track', 25000); player.removeEventListener('pos', onPos); const second = dj.cur?.track;
      step('DJ: the transition plays by itself: a mashup from the stems, both tracks on the same beat', mixing && ok && plan.kind === 'mashup' && stems === 'inst,vox / inst,vox' && lvlMix > 0.005 && gaps.length > 20 && Math.max(...gaps) < 3 && second?.id !== first.id && dj.played.length === 2 && dj.plans[`${first.id}>${second.id}`]?.style === 'mashup',
        `${plan.kind} · layers ${stems} · level ${lvlMix.toFixed(3)} · beats apart ${Math.max(0, ...gaps).toFixed(2)} ms at most over ${gaps.length} readings · ${Math.round(performance.now() - t0)} ms`);
      for (let k = 0; k < 100 && !dj.next; k++) await new Promise((res) => setTimeout(res, 100));
      const far = dj.next?.plan.outAt; const track = wait('track', 30000); const t1 = performance.now(); await dj.skip(); const sooner = dj.next?.plan.outAt; const done = await track;
      step('DJ: Passer mixes into the next track on the next block, then plans the one after', done && sooner <= far && onLine(dj.cur.S, dj.cur.from) && dj.played.length === 3 && Object.keys(dj.plans).length === 2, `${second?.title} → ${dj.cur?.track.title}: exit ${r1(far)} s → ${r1(sooner)} s, in ${Math.round(performance.now() - t1)} ms`);
      this.tracks = all;
      const kept = await this.saveDjSet('Smoke DJ', this.dj.asSet(), this.dj.plans);
      const keptListed = this.sets.find((s) => s.id === kept?.id);
      step('DJ: the set is kept for Reboxed with the transitions it played', keptListed?.trackIds.length >= 2 && Object.keys(keptListed.transitions ?? {}).length === keptListed.trackIds.length - 1, `${keptListed?.trackIds.length} tracks`);
      this.dj.stop();
      this.showTab('work');
      this.nameIn.value = 'Smoke set';
      const saved = await this.save();
      const listed = this.sets.find((s) => s.id === saved?.id);
      step('set saved where Reboxed reads it', listed?.app === 'Remashed' && listed.trackIds.length === 3 && listed.transitions['trk-a>trk-b']?.style === 'mashup' && !this.dirty, `${saved?.name} · ${Object.keys(listed?.transitions ?? {}).length} transitions`);
    } catch (err) { step('smoke ran without error', false, err.stack ?? err); }
    rm.smokeDone({ steps });
  }
}

/** Is this time a block line of the track? */
const onLine = (S, t) => S.blocks.some((b) => Math.abs(b.at - t) < 0.001 || Math.abs(b.end - t) < 0.001);

function findNode(nodes, id) {
  for (const n of nodes ?? []) { if (n.id === id) return n; if (n.children) { const f = findNode(n.children, id); if (f) return f; } }
  return null;
}

/** Reboxed's point names in French. */
function frWhat(w) {
  return String(w).replace(/^start of the last 32-beat phrase$/, 'dernière phrase de 32 temps').replace(/^start of the 32-beat phrase (\d+)th from the end$/, '$1e phrase avant la fin')
    .replace(/^first bar$/, 'première mesure').replace(/ starts \((\d+) bars\)$/, ' ($1 mesures)').replace(/^vocals start \((\d+) s of singing\)$/, 'la voix commence ($1 s de chant)');
}
function frReason(r) {
  return r.replace('same key', 'même tonalité').replace('neighbouring key', 'tonalité voisine').replace(/^vocals ([+-]\d+) semitones?$/, 'voix $1 demi-ton(s)').replace('same tempo', 'même tempo').replace(/^tempo /, 'tempo ')
    .replace(/^sung part (\d+) bars$/, 'partie chantée $1 mesures').replace('same sound', 'même son').replace('close sound', 'son proche').replace('different sound', 'son différent').replace('same genre', 'même genre')
    .replace(/ s of vocals$/, ' s de voix').replace('no stems', 'pas de stems').replace('almost no vocals', 'presque pas de voix').replace('few instrumental parts', "peu de passages sans voix").replace('key unknown', 'tonalité inconnue').replace('tempo unknown', 'tempo inconnu');
}

/** The blend on a strip: vocals of the outgoing track (top), of the incoming one (bottom), clashes in red. */
function drawStrip(c, tr, a, b, va, vb) {
  const g = c.getContext('2d'); const W = c.width; const H = c.height;
  g.clearRect(0, 0, W, H);
  if (tr.outAt == null || tr.inAt == null) return;
  const pa = 60 / (a.bpm || 120); const pb = 60 / (b.bpm || 120); const beats = tr.beats ?? 16;
  const sing = (v, t) => (v ?? []).some(([x, y]) => t >= x && t < y);
  for (let x = 0; x < W; x++) {
    const k = x / W;
    const sa = sing(va, tr.outAt + k * beats * pa); const sb = sing(vb, tr.inAt + k * beats * pb);
    const muted = tr.style === 'mashup';
    if (sa) { g.fillStyle = muted ? '#3a3a3f' : '#2f8fff'; g.fillRect(x, 2, 1, 8); }
    if (sb) { g.fillStyle = muted ? '#ff4fa3' : '#ff7a1a'; g.fillRect(x, 12, 1, 8); }
    if (sa && sb && !muted) { g.fillStyle = 'rgba(250,35,59,.55)'; g.fillRect(x, 0, 1, H); }
  }
  g.fillStyle = '#7d7d82'; g.font = '9px Segoe UI'; g.fillText('voix A', 3, 9); g.fillText('voix B', 3, 20);
}

new App().start().catch((err) => { document.getElementById('app').textContent = `Remashed n'a pas pu démarrer : ${err.message}`; console.error(err); });
