// What an AI is told of a mashup, and what it may answer: the same operations as the editor, each one
// checked. Gemini gets it as one question with what the user wants in their own words; an agent (MCP)
// reads the same pieces one by one. Only text leaves: titles, tempo, key, structure. Never the sound.
import { ACTIONS } from './actions.js';
import { apply, extent, lengthOf, MUSIC, trackOf } from './project.js';
import { ideasFor, propose } from './propose.js';

const r = (x) => Math.round(x * 100) / 100;
export const IDEAS = {
  breaks: "the other track's voice on the breaks and grooves, the drops left clean",
  hook: 'the same, and a short piece of the voice comes back on the drops',
  short: 'a short version: the best parts put together',
  switch: 'the last drop goes on with the other track',
  duet: 'both voices answer each other',
  swap: 'the two tracks change places',
};

/** The operations, for whoever writes them by hand. */
export const OPS_TEXT = `Positions and lengths are in beats of the mashup (0 = start, a bar is 4). \`from\` is a beat of the source track, counted from its bar 1.1.
addTrack {id}: a track of the collection (6 at most; the first one gives the tempo and the key) · removeTrack {ref}
setTempo {bpm} · setKey {key: "8A"}: every track is brought to it · setName {name} · setAbout {title, artist, genre}
setTrack {ref, trim (dB), pitch (semitones), nudge (ms, later when positive), bar (beats: its bars start that much later)}
addClip {track, part, at, len, from, gain (dB), fadeIn, fadeOut (beats)}: part = drums, bass, other, vocals, music (drums + bass + other), all, or full (a track without stems). A lane plays one clip at a time: a new one takes the place of what is under it
moveClips {ids, by or at} · trimClips {ids, edge: "start" or "end", by} · splitClips {ids, at} · duplicateClips {ids, at, times} · deleteClips {ids} · setClips {ids, gain, pitch, fadeIn, fadeOut, mute, from}
addAction {type, lane, at, len, value}: lane = "A:vocals", "A" (the whole track) or "master" · setAction {ids, at, len, value, lane, type} · deleteActions {ids}
setLane {lane, gain (dB), mute} · insertTime {at, len} · deleteTime {at, len} · setMark {at, name} · deleteMark {id}
propose {idea, turn, base}: a whole arrangement made by Remashed, in place of the timeline: idea = ${Object.entries(IDEAS).map(([k, v]) => `${k} (${v})`).join(', ')}; turn = 0, 1, 2… for other choices; base = ref of the track that plays
arrange {clips, actions, marks}: a whole timeline of your own · clear {}
Types of action (usual length in beats): ${Object.entries(ACTIONS).map(([k, a]) => `${k} (${a.len}${a.value === undefined ? '' : `, value ${a.values ? a.values.join('/') : `${a.min}…${a.max}`}${a.unit ? ` ${a.unit}` : ''}, usually ${a.value}`}): ${a.what}`).join('; ')}`;

export const RULES = `Rules of a good mashup:
- One track plays (music: drums, bass, other), another one sings over it. One voice at a time, one bass at a time, one kick at a time.
- Hard and dance music is built in blocks of 32 beats counted from the drop. Everything starts and changes on those lines, for both tracks: a voice clip keeps \`at - from\` a multiple of 16 between the blocks of its track and those of the one that plays.
- A voice leads to the drop and stops at least 1 beat before it; the drop stays clean, or gets a short hook. Never cut a sung phrase in the middle: the sung phrases are given.
- Few actions, where they mean something: an echo on the last word, 1 beat of silence or a roll right before a drop, the bass out over the last 8 beats of a groove, a filter up before a change.`;

/** The tracks of the mashup: what they are, their parts and where someone sings. */
export function tracksText(p) {
  return p.tracks.map((t) => { const [a, b] = extent(t); return `${t.ref} = "${t.title}" by ${t.artist || '?'} · ${r(t.bpm)} BPM · key ${t.key || '?'}${t.pitch ? ` played ${t.pitch > 0 ? '+' : ''}${t.pitch} semitones` : ''}${t.genre ? ` · ${t.genre}` : ''} · beats ${a} to ${b}${t.stems ? '' : ' · no stems: only the part "full"'}
  parts (start beat+length): ${t.blocks.map((x) => `${x.what} ${r(x.at)}+${r(x.beats)}`).join(', ')}
  sung: ${t.sung.map(([x, y]) => `${r(x)}-${r(y)}`).join(', ') || 'nothing'}`; }).join('\n');
}
/** The timeline: clips that move together on one line, actions, marks. */
export function timelineText(p) {
  const seen = new Set(); const l = [];
  for (const c of [...p.clips].sort((x, y) => x.at - y.at)) {
    if (seen.has(c.id)) continue; const mates = c.group ? p.clips.filter((x) => x.group === c.group && x.track === c.track && x.at === c.at && x.len === c.len && x.from === c.from) : [c]; mates.forEach((x) => seen.add(x.id)); const parts = mates.map((x) => x.part);
    const part = MUSIC.every((x) => parts.includes(x)) ? (parts.includes('vocals') ? 'all' : 'music') : parts.join('+'); l.push(`${mates.map((x) => x.id).join('+')}: ${c.track}:${part} at ${r(c.at)} len ${r(c.len)} from ${r(c.from)}${c.gain ? ` gain ${r(c.gain)}` : ''}${c.mute ? ' muted' : ''}`);
  }
  return `${p.name}: ${r(p.bpm)} BPM, key ${p.key || '?'}, ${r(lengthOf(p))} beats (${Math.round((lengthOf(p) * 60) / p.bpm)} s)
clips: ${l.length ? `\n${l.join('\n')}` : 'none'}
actions: ${p.actions.length ? `\n${p.actions.map((a) => `${a.id}: ${a.type}${a.value !== undefined ? ` ${a.value}` : ''} on ${a.lane} at ${r(a.at)} len ${r(a.len)}`).join('\n')}` : 'none'}
marks: ${p.marks.map((m) => `${m.id} ${m.name} at ${r(m.at)}`).join(', ') || 'none'}`;
}

/** The question for Gemini. fits: tracks of the collection that could be added [{id, title, artist, bpm, key, why}]. */
export function assistPrompt(p, wish, { fits = [], selection = null } = {}) {
  const make = (n) => `You are a mashup producer working inside an editor. The user asks for something in their own words (French or English); answer with operations that do exactly that, and nothing they did not ask for.

${OPS_TEXT}

${RULES}

TRACKS OF THE MASHUP
${p.tracks.length ? tracksText(p) : 'none yet'}

TIMELINE
${timelineText(p)}
${selection ? `The user has selected: ${selection}\n` : ''}${fits.length && p.tracks.length < 6 ? `\nTRACKS THAT COULD BE ADDED (addTrack with the id)\n${fits.slice(0, n).map((f) => `${f.id}: "${f.title}" by ${f.artist || '?'} · ${f.bpm} BPM · ${f.key}${f.why ? ` · ${f.why}` : ''}`).join('\n')}\n` : ''}
Ideas Remashed can make by itself here: ${ideasFor(p).join(', ') || 'none (two tracks with stems are needed, one of them sung)'}.

THE USER ASKS: ${String(wish).slice(0, 2000)}

Answer with JSON only: {"say": "one or two short sentences in the user's language: what you did, or why it cannot be done", "ops": [{"do": "addAction", "type": "echo", "lane": "B:vocals", "at": 120, "len": 1}]}`;
  let text = make(40); for (const n of [20, 8, 0]) { if (text.length < 56000) break; text = make(n); } return text;
}

/** What the AI answered: {say, ops}. Throws when it is not an answer. */
export function readAnswer(text) {
  const s = String(text ?? '').trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim(); let j = null;
  try { j = JSON.parse(s); } catch { const a = s.indexOf('{'); const b = s.lastIndexOf('}'); if (a >= 0 && b > a) try { j = JSON.parse(s.slice(a, b + 1)); } catch { /* not JSON at all */ } }
  if (Array.isArray(j)) j = { ops: j }; if (!j || typeof j !== 'object') throw new Error('The AI did not answer in the expected form');
  return { say: String(j.say ?? '').slice(0, 600), ops: (Array.isArray(j.ops) ? j.ops : []).filter((x) => x && typeof x === 'object').slice(0, 500) };
}

/**
 * Runs operations from an AI. `addTrack {id}` is listened to first (listen(id) → a source), `propose` becomes
 * the arrangement it names. {project, made, done, errors}: what makes no sense is left out and told.
 */
export async function runOps(project, ops, { listen }) {
  const errors = []; const made = []; let done = 0; let p = project;
  for (const [i, op] of (Array.isArray(ops) ? ops : []).slice(0, 500).entries()) {
    try {
      let l = [op];
      if (op?.do === 'addTrack') { const id = String(op.id ?? ''); const there = p.tracks.find((t) => t.id === id); if (there) throw new Error(`this track is already there: ${there.ref}`); l = [{ do: 'addTrack', track: await listen(id) }]; }
      if (op?.do === 'propose') { if (op.base && !trackOf(p, String(op.base))) throw new Error(`There is no track ${op.base}`); const x = propose(p, { idea: Object.hasOwn(IDEAS, op.idea ?? 'breaks') ? op.idea ?? 'breaks' : 'breaks', turn: Math.max(0, Math.round(Number(op.turn) || 0)), base: op.base ? String(op.base) : null }); if (!x) throw new Error('two tracks with stems are needed, one of them sung'); l = x.ops; }
      for (const o of l) { const res = apply(p, o); p = res.project; made.push(...res.made); } done++;
    } catch (err) { errors.push(`${i + 1}. ${op?.do ?? '?'}: ${err.message}`); }
  }
  return { project: p, made, done, errors };
}
