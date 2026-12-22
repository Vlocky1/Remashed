// The self-test: a whole mashup made on the made-up collection, changed, heard, saved, opened, exported,
// then the MP3 is decoded again and measured.
import { exportMashup } from './ui/export.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
export async function run(app) {
  const steps = []; const errors = []; window.addEventListener('error', (e) => errors.push(e.message)); window.addEventListener('unhandledrejection', (e) => errors.push(String(e.reason?.message ?? e.reason)));
  const step = async (name, fn) => { try { const info = await fn(); steps.push({ name, ok: true, info: String(info ?? '') }); } catch (err) { steps.push({ name, ok: false, info: String(err?.message ?? err) }); } }; const must = (ok, text) => { if (!ok) throw new Error(text); };
  const { session, player, library, timeline } = app; const until = async (fn, ms = 40000) => { const t = performance.now(); while (!fn()) { if (performance.now() - t > ms) throw new Error('too long'); await wait(50); } };

  await step('the collection is read', async () => { await until(() => library.tracks.length === 3 && !library.reading); must(Object.keys(library.has).length === 2, 'stems not found'); return `${library.tracks.length} tracks`; });
  await step('one click makes a whole mashup', async () => { await app.run.propose(); const { p } = session; must(p.tracks.length === 2 && p.clips.some((c) => c.part === 'vocals') && p.clips.some((c) => c.part === 'bass') && p.actions.length > 0, 'not a whole mashup'); await window.rm.smoke.shot('mashup'); return `${p.clips.length} clips, ${p.actions.length} actions`; });
  await step('edits, and all of them taken back', async () => {
    const before = session.p; const v = before.clips.find((c) => c.part === 'vocals'); must(session.edit({ do: 'moveClips', ids: [v.id], by: 32 }, 'move'), 'move'); must(session.edit({ do: 'splitClips', ids: [v.id], at: v.at + 40 }, 'split'), 'split'); must(session.edit({ do: 'addAction', type: 'filter', lane: 'A', at: 8, len: 8 }, 'action'), 'action'); must(session.p !== before, 'nothing changed');
    for (let i = 0; i < 3; i++) session.undo(); must(JSON.stringify(session.p.clips) === JSON.stringify(before.clips) && session.p.actions.length === before.actions.length, 'undo did not bring it back');
  });
  await step('a clip dragged with the mouse', async () => {
    const v = session.p.clips.find((c) => c.part === 'vocals'); const el = [...timeline.el.querySelectorAll('.clip')].find((x) => x.dataset.ids === v.id); const r = el.getBoundingClientRect(); const x = r.left + r.width / 2; const y = r.top + r.height / 2; const send = (to, type, px) => to.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, clientX: px, clientY: y })); const by = 8 * timeline.ppb;
    send(el, 'pointerdown', x); send(window, 'pointermove', x + by / 2); send(window, 'pointermove', x + by); send(window, 'pointerup', x + by); const n = session.p.clips.find((c) => c.id === v.id); must(Math.abs(n.at - v.at - 8) < 0.01, `moved by ${n.at - v.at} beats`); session.undo(); return '8 beats';
  });
  await step('it plays, from where it is asked', async () => { await player.play(100); await until(() => player.playing); const a = player.beat; await wait(900); const b = player.beat; const { peak } = player.level(); player.stop(); must(b > a + 1 && b < a + 4, `went from ${a.toFixed(2)} to ${b.toFixed(2)}`); must(peak > 0.01, 'nothing is heard'); return `peak ${peak.toFixed(2)}`; });
  await step('saved, and opened as it was', async () => { must(await session.save(), 'not saved'); const { p, file } = session; must(!session.dirty, 'still not saved'); await session.open(file); must(JSON.stringify(session.p.clips) === JSON.stringify(p.clips) && session.p.id === p.id, 'not the same'); });
  await step('exported, decoded and measured', async () => {
    const x = await exportMashup({ session, bank: app.bank, player }); must(x.check.holes === 0, `holes: ${x.check.holes} s`); must(x.check.peak <= 1, `peak ${x.check.peak}`); const name = x.file.split(/[\\/]/).pop(); const bytes = await window.rm.smoke.read('mashups', name); const b = await new OfflineAudioContext(2, 1, 44100).decodeAudioData(bytes); const d = b.getChannelData(0); const { p } = session; const spb = 60 / p.bpm; const drop = p.marks.find((m) => /^Drop/.test(m.name))?.at ?? 0; const off = [];
    for (let k = 1; k < 24; k++) { const c = Math.round((x.grid.firstBeat + (drop + k) * spb) * 44100); let top = 0; for (let i = c; i < c + 1300; i++) top = Math.max(top, Math.abs(d[i])); let i = c - 900; while (i < c + 1300 && Math.abs(d[i]) < top * 0.5) i++; off.push(((i - c) / 44100) * 1000); } off.sort((a, z) => a - z); const mid = off[off.length >> 1]; must(Math.abs(mid) < 8, `beats ${mid.toFixed(1)} ms off`);
    const j = JSON.parse(new TextDecoder().decode(await window.rm.smoke.read('mashups', `${p.id}.json`))); must(j.kind === 'mashup' && j.file === name && j.grid.bpm === p.bpm && j.cues.length > 0 && j.project.endsWith('.rmshd'), 'its description is wrong'); return `${b.duration.toFixed(1)} s, beats within ${mid.toFixed(1)} ms, peak ${(20 * Math.log10(x.check.peak)).toFixed(1)} dB`;
  });
  await step('no error in the page', () => { must(!errors.length, errors.join(' | ')); });
  window.rm.smoke.done({ steps });
}
