// The finished mashup: the MP3, measured, put where Reboxed finds it (<database>/remashed/mashups), its
// project saved beside. The window asks for the title and shows what was measured.
import { errText, tx } from '../../shared/i18n.js';
import { trackOf } from '../../shared/project.js';
import { makeMp3 } from '../audio/render.js';
import { fmtTime, h, modal, put } from './dom.js';
import { icon } from './icons.js';

/** Both covers in one picture, cut across: null when there is none. */
export async function cover(p) {
  const refs = [...new Set(p.clips.filter((c) => c.part !== 'vocals').map((c) => c.track)), ...p.clips.filter((c) => c.part === 'vocals').map((c) => c.track)]; const ids = [...new Set(refs)].slice(0, 2).map((r) => trackOf(p, r)?.id).filter(Boolean);
  const l = (await Promise.all(ids.map(async (id) => { const b = await window.rm.lib.artwork(id).catch(() => null); return b ? createImageBitmap(new Blob([b])).catch(() => null) : null; }))).filter(Boolean); if (!l.length) return null; const n = 600; const c = new OffscreenCanvas(n, n); const g = c.getContext('2d'); const fill = (m) => { const k = Math.max(n / m.width, n / m.height); g.drawImage(m, (n - m.width * k) / 2, (n - m.height * k) / 2, m.width * k, m.height * k); };
  fill(l[0]); if (l[1]) { g.save(); g.beginPath(); g.moveTo(n * 0.62, 0); g.lineTo(n, 0); g.lineTo(n, n); g.lineTo(n * 0.38, n); g.closePath(); g.clip(); fill(l[1]); g.restore(); g.strokeStyle = '#fff'; g.lineWidth = 6; g.beginPath(); g.moveTo(n * 0.62, -4); g.lineTo(n * 0.38, n + 4); g.stroke(); } return (await c.convertToBlob({ type: 'image/jpeg', quality: 0.88 })).arrayBuffer();
}

/**
 * Makes the MP3 and gives it its place. Returns {file, duration, size, check, grid, job}. elsewhere: only made (the
 * caller then saves it where it wants).
 */
export async function exportMashup({ session, bank, player, kbps = 320, onPart = () => {}, signal = null, elsewhere = false }) {
  const { p } = session; if (!p.clips.length) throw new Error('There is nothing to export'); player.stop(); const about = session.about(); if (!elsewhere) { const r = await window.rm.mashup.ready(); if (!r.ok) throw new Error(`The database folder of Reboxed is not there (${r.database}): plug its drive in, or save the MP3 elsewhere`); }
  if (!elsewhere && (session.dirty || !session.file)) await session.save(); // the MP3 always has its project
  const made = await makeMp3(p, bank, { kbps, signal, onPart, tags: { ...about, bpm: p.bpm, key: p.key, comment: 'Remashed', cover: await cover(p) } }); if (elsewhere) return { ...made, name: about.artist ? `${about.artist} - ${about.title}` : about.title };
  // the marks that matter most become the cue points of Reboxed (8 at most)
  const keep = p.marks.length <= 8 ? p.marks : [...p.marks].sort((a, b) => (/drop|break|intro/i.test(b.name) ? 1 : 0) - (/drop|break|intro/i.test(a.name) ? 1 : 0) || a.at - b.at).slice(0, 8).sort((a, b) => a.at - b.at);
  const done = await window.rm.mashup.commit(made.job, { id: p.id, ...about, key: p.key, grid: made.grid, cues: keep.map((m) => ({ name: m.name, start: made.at(m.at) })), project: session.file ?? '' }); session.exported = done.file; return { ...made, ...done };
}

const STAGE = { stems: tx('Bringing the stems to the tempo and the key…'), mix: tx('Mixing…'), mp3: tx('Writing the MP3…'), check: tx('Checking it: beats, holes, level…') }; const SHARE = { stems: [0, 0.35], mix: [0.35, 0.6], mp3: [0.6, 0.9], check: [0.9, 1] };

export async function openExport({ session, bank, player, settings }) {
  const { p } = session; if (!p.clips.length) { session.tell(tx('Put something on the timeline first')); return; } const ready = await window.rm.mashup.ready(); const before = ready.ok ? (await window.rm.mashup.list())[p.id] : null; const about = session.about(); const input = (v, max) => h('input.text', { type: 'text', value: v, maxLength: max, spellcheck: false }); const title = input(about.title, 200); const artist = input(about.artist, 200); const genre = input(about.genre, 80);
  const kbps = h('select', {}, [[320, tx('320 kbps (best)')], [256, '256 kbps'], [192, tx('192 kbps (small file)')]].map(([v, l]) => h('option', { value: v, selected: settings.kbps === v }, l))); const fill = h('i'); const stage = h('p.ex-stage'); const prog = h('div.ex-prog', { hidden: true }, h('div.ex-bar', {}, fill), stage); const out = h('div.ex-out', { hidden: true }); const form = h('div.form-grid.ex-form', {}, h('label', {}, tx('Title')), title, h('label', {}, tx('Artist')), artist, h('label', {}, tx('Genre')), genre, h('label', {}, tx('Quality')), kbps);
  const where = h(`p.ex-where${ready.ok ? '' : '.bad'}`, {}, ready.ok ? (before ? tx('It takes the place of the one exported before, in Reboxed too.') : tx('Reboxed adds it by itself to the collection and to the playlist Remashed, with its exact beat grid.')) : tx`The database folder of Reboxed cannot be reached (${ready.database}): is its drive plugged in? You can save the MP3 elsewhere meanwhile.`);
  const go = h('button.dbtn.ex-go', { type: 'button', disabled: !ready.ok }, icon('export'), h('span', {}, tx('Export'))); const else1 = h('button.dbtn', { type: 'button' }, tx('Save the MP3 elsewhere…')); const stop = h('button.dbtn', { type: 'button', hidden: true }, tx('Stop')); let ctl = null;
  const work = async (elsewhere) => {
    ctl = new AbortController(); const words = { title: title.value.trim(), artist: artist.value.trim(), genre: genre.value.trim() }; if (words.title !== about.title || words.artist !== about.artist || words.genre !== about.genre) session.edit({ do: 'setAbout', ...words }, tx('Title and artist')); settings.kbps = Number(kbps.value); settings.save(); for (const x of [title, artist, genre, kbps, go, else1]) x.disabled = true; stop.hidden = false; prog.hidden = false; out.hidden = true;
    const onPart = (s, k) => { const [a, b] = SHARE[s]; fill.style.transform = `scaleX(${(a + (b - a) * k).toFixed(3)})`; put(stage, STAGE[s]); };
    try {
      const r = await exportMashup({ session, bank, player, kbps: settings.kbps, onPart, signal: ctl.signal, elsewhere }); if (elsewhere) { const f = await window.rm.mashup.elsewhere(r.job, r.name); if (!f) { prog.hidden = true; return; } r.file = f; }
      out.replaceChildren(h('p.ex-ok', {}, h('b', {}, '✓ '), elsewhere ? tx('The MP3 is saved.') : before ? tx('The mashup was replaced: Reboxed takes the new one the next time you go back to it.') : tx('The mashup is ready: Reboxed adds it to the playlist Remashed the next time you go back to it.')), h('p.ex-file', {}, r.file), h('p.hint', {}, tx`${fmtTime(r.duration)} · ${(r.size / 1048576).toFixed(1)} MB · checked after encoding: beats in place, no hole, loudest point ${(20 * Math.log10(Math.max(1e-4, r.check.peak))).toFixed(1)} dB`), h('div.frow', {}, h('button.dbtn', { type: 'button', onclick: () => window.rm.mashup.show(elsewhere ? null : p.id) }, icon('folder'), h('span', {}, tx('Show the file'))), elsewhere ? null : h('button.dbtn', { type: 'button', onclick: async () => { const f = await window.rm.mashup.elsewhere(r.job, words.artist ? `${words.artist} - ${words.title}` : words.title); if (f) session.tell(tx`Saved: ${f}`); } }, tx('Save a copy elsewhere…')))); out.hidden = false; prog.hidden = true; form.hidden = true; where.hidden = true; go.hidden = true; else1.hidden = true;
    } catch (err) { prog.hidden = true; if (ctl.signal.aborted) return; out.replaceChildren(h('p.ex-bad', {}, errText(err))); out.hidden = false; } finally { stop.hidden = true; for (const x of [title, artist, genre, kbps, else1]) x.disabled = false; go.disabled = !ready.ok; ctl = null; }
  };
  go.onclick = () => work(false); else1.onclick = () => work(true); stop.onclick = () => ctl?.abort(); form.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); if (!go.disabled) work(false); } });
  await modal(before ? tx('Export the mashup again') : tx('Export the mashup'), h('div.ex', {}, form, where, prog, out, h('div.ex-tools', {}, else1, h('div.spacer'), stop, go)), [{ label: tx('Close'), value: null }]); ctl?.abort();
}
