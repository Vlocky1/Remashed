// What an AI agent (through the MCP server) may ask of the open mashup. The same operations as the editor,
// checked the same way, each call one step of undo.
import { ACTION_TYPES } from '../shared/actions.js';
import { OPS_TEXT, RULES, timelineText } from '../shared/assist.js';
import { lengthOf } from '../shared/project.js';
import { ideasFor } from '../shared/propose.js';
import { exportMashup } from './ui/export.js';

const r = (x) => Math.round(x * 100) / 100;
export function agentDoor({ session, library, player, bank, settings }) {
  const state = () => {
    const { p } = session; const n = lengthOf(p); return {
      name: p.name, file: session.file, unsaved: session.dirty, bpm: p.bpm, key: p.key, beats: r(n), seconds: Math.round((n * 60) / p.bpm), playhead: r(player.beat),
      tracks: p.tracks.map((t) => ({ ref: t.ref, id: t.id, title: t.title, artist: t.artist, genre: t.genre, bpm: r(t.bpm), key: t.key, pitch: t.pitch, trim: t.trim, stems: t.stems, parts: t.blocks.map((b) => ({ what: b.what, at: r(b.at), beats: r(b.beats) })), sung: t.sung.map(([a, b]) => [r(a), r(b)]) })),
      clips: p.clips.map(({ id, track, part, at, len, from, gain, pitch, fadeIn, fadeOut, mute, group }) => ({ id, track, part, at, len, from, ...(gain ? { gain } : {}), ...(pitch ? { pitch } : {}), ...(fadeIn ? { fadeIn } : {}), ...(fadeOut ? { fadeOut } : {}), ...(mute ? { mute } : {}), ...(group ? { group } : {}) })), actions: p.actions, marks: p.marks, mix: p.mix, ideas: ideasFor(p),
    };
  };
  const after = (x) => ({ done: x.done, made: x.made, errors: x.errors, timeline: timelineText(session.p) }); const line = (t) => { const i = library.info[t.id]; const f = library.fit(t, session.p); return { id: t.id, title: t.title, artist: t.artist, genre: t.genre, bpm: t.bpm, key: t.key, stems: !library.has[t.id] ? 'none' : i?.fault ? 'faulty' : i?.quality ?? 'yes', sungBars: library.sung(t), ...(f ? { fit: f.ok ? f.score : 0, why: f.reasons?.join(', ') } : {}) }; };
  const methods = {
    get_project: state, how_to: () => `${OPS_TEXT}\nAll the types of action: ${ACTION_TYPES.join(', ')}\n\n${RULES}`,
    search_tracks: ({ query = '', fits = false, stems = false }) => { let l = library.search(String(query)); if (stems || fits) l = l.filter((t) => library.has[t.id]); if (fits) l = l.map((t) => [t, session.p.tracks.length ? library.fit(t, session.p) : null]).filter(([t, f]) => (f ? f.ok : library.usable(t))).sort((a, b) => (b[1]?.score ?? 0) - (a[1]?.score ?? 0)).map(([t]) => t); return { found: l.length, tracks: l.slice(0, 50).map(line) }; },
    add_track: async ({ id }) => after(await session.run([{ do: 'addTrack', id: String(id) }], undefined)),
    propose: async ({ idea = 'breaks', turn = 0, base }) => after(await session.run([{ do: 'propose', idea, turn, base }], undefined)),
    edit: async ({ ops }) => after(await session.run(Array.isArray(ops) ? ops : [], undefined)),
    undo: () => { session.undo(); return timelineText(session.p); }, redo: () => { session.redo(); return timelineText(session.p); },
    play: async ({ from, stop }) => { if (stop) { player.stop(); return 'stopped'; } if (!session.p.clips.length) throw new Error('There is nothing to play yet'); await player.play(Number.isFinite(from) ? Math.max(0, from) : undefined); return `playing from beat ${r(player.beat)}`; },
    new_project: ({ name }) => { if (session.dirty) throw new Error('The mashup that is open is not saved: call save_project first'); session.fresh(name ? String(name) : undefined); return state(); },
    save_project: async ({ name }) => { if (name) session.edit({ do: 'setName', name: String(name) }, 'Name', { quiet: true }); await session.save(); return { file: session.file }; },
    export_mp3: async ({ kbps }) => { const x = await exportMashup({ session, bank, player, kbps: [320, 256, 192].includes(kbps) ? kbps : settings.kbps }); return { file: x.file, seconds: r(x.duration), grid: x.grid, checked: { peak: r(20 * Math.log10(x.check.peak)), holes: x.check.holes } }; },
  };
  return window.rm.onRpc(async ({ id, method, params }) => { try { if (!Object.hasOwn(methods, method)) throw new Error(`Unknown method ${method}`); window.rm.rpcReply({ id, result: await methods[method](params ?? {}) }); } catch (err) { window.rm.rpcReply({ id, error: String(err?.message ?? err) }); } });
}
