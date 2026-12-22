// The DJ, after Spotify's DJ: you say what you want ("du rawstyle qui monte", "surprends-moi") or tap a
// vibe, and it plays your Reboxed collection for you, track after track: what may come next (key, tempo,
// sound, genre, artists that go together, the energy you asked for). How to go there is in mix.js. Pure
// functions: the page and the tests use the same rules.
import { compatibleKeys } from './keys.js';
import { tempoChange, mashupFit, vibe } from './remash.js';

export const plain = (s) => String(s ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

/** Energy 0..1 from Reboxed's sound features (same formula as Reboxed's suggestions), null if unknown. */
export function energyOf(t) {
  const f = t?.features;
  if (!Array.isArray(f) || f.length < 18) return null;
  return clamp(0.5 * f[13] + 0.3 * f[16] + 0.2 * f[15], 0, 1);
}

// Words a listener may use, and what they mean here.
const UP = /\b(monte|monter|montee|energ\w*|enerve\w*|fort|forte|banger\w*|peak|pic|hard|vener|vnr|fou|folie|explos\w*|defonce|tabass\w*|bourrin\w*|rapide|vite|dance|danser)\b/;
const DOWN = /\b(calme|chill|doux|douce|tranquille|pose|posee|lent|lente|relax\w*|cool|detente|apero|warm ?up|echauffement|soft)\b/;
const NO_MASH = /\b(sans|pas de|aucun|zero)\s+mash ?ups?\b/;
const MASH = /\bmash ?ups?\b/;
const SURPRISE = /\b(surpren\w*|n importe|random|hasard|au pif|ce que tu veux|tout)\b/;
const GENRE_WORDS = {
  hardstyle: ['hardstyle', 'rawstyle', 'rawtempo', 'euphoric'],
  hardcore: ['hardcore', 'frenchcore', 'uptempo', 'frapcore', 'terror'],
  techno: ['techno', 'schranz', 'hard techno', 'acid'],
  house: ['house', 'tech house', 'deep house', 'disco'],
  rap: ['rap', 'hip hop', 'trap', 'drill'],
  pop: ['pop', 'variete', 'music'],
};

/**
 * What the listener asked for: {genres: [collection genres], bpm: [lo, hi] | null, energy: 'up' | 'down' | null,
 * mashups: 'more' | 'none' | null, artists: [names], surprise, text}. `genres` and `artists` are the
 * collection's own values (only those the request names).
 */
export function parseRequest(text, { genres = [], artists = [] } = {}) {
  const q = ` ${plain(text)} `;
  const out = { genres: [], bpm: null, energy: null, mashups: null, artists: [], surprise: false, text: String(text ?? '').trim() };
  if (!q.trim()) { out.surprise = true; return out; }
  if (UP.test(q)) out.energy = 'up'; else if (DOWN.test(q)) out.energy = 'down';
  if (NO_MASH.test(q)) out.mashups = 'none'; else if (MASH.test(q)) out.mashups = 'more';
  if (SURPRISE.test(q)) out.surprise = true;
  const m = /\b(\d{2,3})\s*(?:bpm)?\b/.exec(q);
  if (m && Number(m[1]) >= 60 && Number(m[1]) <= 220) out.bpm = [Number(m[1]) - 4, Number(m[1]) + 4];
  const wanted = new Set();
  for (const g of genres) { const p = plain(g); if (p.length >= 3 && q.includes(` ${p} `)) wanted.add(g); }
  for (const words of Object.values(GENRE_WORDS)) {
    if (!words.some((w) => q.includes(` ${w} `))) continue;
    for (const g of genres) { const p = plain(g); if (words.some((w) => p.includes(w))) wanted.add(g); }
  }
  out.genres = [...wanted];
  for (const a of artists) { const p = plain(a); if (p.length >= 4 && q.includes(` ${p} `)) out.artists.push(a); }
  return out;
}

/** A short French description of a request, for the DJ's voice and the screen. */
export function describeRequest(r) {
  const bits = [];
  if (r.artists?.length) bits.push(r.artists.slice(0, 2).join(' et '));
  if (r.genres?.length) bits.push(r.genres.slice(0, 3).join(', '));
  if (r.bpm) bits.push(`autour de ${Math.round((r.bpm[0] + r.bpm[1]) / 2)} BPM`);
  if (r.energy === 'up') bits.push('ça monte');
  if (r.energy === 'down') bits.push('tranquille');
  if (r.mashups === 'more') bits.push('plein de mashups');
  if (r.mashups === 'none') bits.push('sans mashup');
  return bits.length ? bits.join(' · ') : 'un peu de tout';
}

/** The tracks the DJ may play: known tempo, key and length, and what the request allows (if enough). */
export function djPool(tracks, req, { min = 6, minDur = 60 } = {}) {
  const ok = tracks.filter((t) => t.bpm > 0 && t.key && t.duration > minDur && !t.missing && t.online !== false);
  let pool = ok;
  if (req.genres?.length) { const g = new Set(req.genres); const f = pool.filter((t) => g.has(t.genre)); if (f.length >= min) pool = f; }
  if (req.artists?.length) {
    const a = new Set(req.artists.map(plain));
    const byArtist = pool.filter((t) => a.has(plain(t.artist)));
    if (byArtist.length && !req.genres?.length) {
      // the artist's genres around the artist's own tracks
      const g = new Set(byArtist.map((t) => t.genre).filter(Boolean));
      const f = ok.filter((t) => a.has(plain(t.artist)) || g.has(t.genre));
      if (f.length >= min) pool = f;
    }
  }
  if (req.bpm) { const f = pool.filter((t) => bpmNear(t.bpm, req.bpm)); if (f.length >= min) pool = f; }
  return pool;
}

const bpmNear = (bpm, [lo, hi]) => [bpm, bpm * 2, bpm / 2].some((b) => b >= lo && b <= hi);

/** A title without its versions: "Popopop (X Remix)" and "Popopop - Extended" are the same song. */
const songOf = (title) => plain(String(title ?? '').replace(/[([{].*$/, '')).trim() || plain(title);
const sameSong = (a, b) => !!a && !!b && (a === b || (Math.min(a.length, b.length) >= 5 && (a.startsWith(`${b} `) || b.startsWith(`${a} `))));

const MAX_TEMPO = 6; // %: further apart, two tracks cannot play together

/**
 * How good `b` is right after `cur` ({score (about 0-110), why}, or null = never): key, tempo, sound,
 * genre, artists that go together (Deezer), the energy asked for, a mashup within reach. ctx: {req,
 * recentArtists: Set, related: Set of plain artist names, stems: id -> {playable, vocals}, jitter: 0..1,
 * anyTempo (even a tempo too far to be mixed)}.
 */
export function nextScore(cur, b, ctx) {
  if (!cur) return { score: 50, why: [] };
  const tc = tempoChange(b.bpm, cur.bpm);
  if (!ctx.anyTempo && (tc == null || Math.abs(tc) > MAX_TEMPO)) return null;
  let s = 0; const why = [];
  const keys = compatibleKeys(cur.key);
  if (b.key === cur.key) { s += 30; why.push('même tonalité'); } else if (keys.includes(b.key)) { s += 26; why.push('tonalité voisine'); }
  s += Math.round(20 * Math.max(0, 1 - Math.abs(tc ?? 99) / 8) ** 1.3);
  if (tc != null && Math.abs(tc) <= 1) why.push('même tempo');
  const v = vibe(cur, b);
  s += v == null ? 6 : Math.round(12 * v);
  const req = ctx.req ?? {};
  if (req.genres?.length) { if (req.genres.includes(b.genre)) s += 12; } else if (b.genre && b.genre === cur.genre) s += 8;
  if (ctx.related?.has(plain(b.artist))) { s += 10; why.push('artiste proche'); }
  if (ctx.recentArtists?.has(plain(b.artist))) s -= 25;
  const ea = energyOf(cur); const eb = energyOf(b);
  if (ea != null && eb != null) {
    const d = eb - ea;
    if (req.energy === 'up') { s += clamp(Math.round(d * 60) + 4, -8, 12); if (d > 0.04) why.push('ça monte'); } else if (req.energy === 'down') { s += clamp(Math.round(-d * 60) + 4, -8, 12); } else s += Math.round(6 * (1 - Math.min(1, Math.abs(d) * 4)));
  }
  if (req.bpm && bpmNear(b.bpm, req.bpm)) s += 6;
  const sa = ctx.stems?.[cur.id]; const sb = ctx.stems?.[b.id];
  if (req.mashups !== 'none' && sa?.playable && sb?.playable) {
    const f = mashupFit(cur, b, sa.vocals, sb.vocals);
    if (f.ok && f.score >= 60) { s += req.mashups === 'more' ? 18 : 6; why.push('mashup possible'); }
  }
  s += Math.round((ctx.jitter ?? 0) * 10);
  return { score: Math.max(0, s), why };
}

/**
 * Every track that may follow `cur`, best first: [{track, score, why}]. not: ids never to propose, titles:
 * the last ones played (another version of the same song waits). o: see nextScore.
 */
export function rankNext(cur, pool, { not = new Set(), titles = [], rnd = Math.random, ...o } = {}) {
  const title = cur ? plain(cur.title) : null; const songs = titles.map(songOf); const out = [];
  for (const b of pool) {
    if (not.has(b.id) || (cur && (b.id === cur.id || plain(b.title) === title))) continue;
    const r = nextScore(cur, b, { ...o, jitter: rnd() });
    if (!r) continue;
    if (songs.length) { const song = songOf(b.title); if (songs.some((x) => sameSong(x, song))) r.score = Math.max(0, r.score - 40); }
    out.push({ track: b, ...r });
  }
  return out.sort((x, y) => y.score - x.score);
}

/**
 * The next tracks after `cur` (n of them, each one chosen after the one before), never one already played
 * or queued. recent, titles: the last artists and titles. rnd: () => 0..1. Returns [{track, score, why}].
 */
export function pickNext(cur, pool, { played = new Set(), recent = [], titles = [], req = {}, related = new Set(), stems = {}, n = 1, rnd = Math.random, anyTempo = false } = {}) {
  const out = []; const not = new Set(played); if (cur) not.add(cur.id); let a = cur; const artists = recent.slice(-3).map(plain);
  for (let k = 0; k < n; k++) {
    const recentArtists = new Set([...artists, ...out.map((x) => plain(x.track.artist))].slice(-3));
    const best = rankNext(a, pool, { not, titles: [...titles, ...out.map((x) => x.track.title)], recentArtists, req, related: k === 0 ? related : new Set(), stems, rnd, anyTempo })[0];
    if (!best) break;
    out.push(best); not.add(best.track.id); a = best.track;
  }
  return out;
}

/** The first track: what the request names first, else a track of the right energy to start with. */
export function pickFirst(pool, req, { rnd = Math.random, played = new Set() } = {}) {
  const list = pool.filter((t) => !played.has(t.id));
  if (!list.length) return null;
  if (req.artists?.length) { const a = new Set(req.artists.map(plain)); const f = list.filter((t) => a.has(plain(t.artist))); if (f.length) return f[Math.floor(rnd() * f.length)]; }
  const withE = list.map((t) => ({ t, e: energyOf(t) ?? 0.5 })).sort((x, y) => x.e - y.e);
  // going up: start low; going down: start high; else around the middle
  const at = req.energy === 'up' ? 0.2 : req.energy === 'down' ? 0.8 : 0.5;
  const i = clamp(Math.round(at * (withE.length - 1) + (rnd() - 0.5) * withE.length * 0.3), 0, withE.length - 1);
  return withE[i].t;
}
