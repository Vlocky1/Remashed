// How things are called and drawn on screen: parts, actions, places, keys.
import { ACTIONS } from '../../shared/actions.js';
import { tx } from '../../shared/i18n.js';
import { parseKey, toCamelot } from '../../shared/keys.js';
import { h } from './dom.js';

export const PART_NAME = { drums: tx('Drums'), bass: tx('Bass'), other: tx('Melody'), vocals: tx('Voice'), full: tx('Whole track'), music: tx('Music') };
export const PART_ICON = { drums: 'drums', bass: 'bass', other: 'note', vocals: 'vocals', full: 'wave', music: 'wave' };
/** The colours of the stems, the same as in Reboxed. */
export const PART_COLOR = { drums: '#ffa91f', bass: '#3d8dff', other: '#3ddc84', vocals: '#ff4fa3', full: '#9aa4b8' };
export const REF_COLOR = { A: '#2f8fff', B: '#ff7a1a', C: '#2dd728', D: '#c27dff', E: '#33d4e8', F: '#ffd34a', G: '#ff6b8b', H: '#9aa4b8' };
/** Reboxed's phrase colours: chorus, verse, down, up. */
export const BLOCK_COLOR = { drop: '#ff3f6c', groove: '#3fdc5a', break: '#25e6d6', build: '#ff9a1f' };
export const BLOCK_NAME = { drop: tx('Drop'), groove: tx('Groove'), break: tx('Break'), build: tx('Build-up') };

export const ACTION_NAME = { mute: tx('Mute'), volume: tx('Volume'), fade: tx('Fade'), lowcut: tx('Bass out'), filter: tx('Filter'), echo: tx('Echo'), reverb: tx('Reverb'), stutter: tx('Roll'), brake: tx('Vinyl stop'), reverse: tx('Reverse'), silence: tx('Silence') };
export const ACTION_ICON = { mute: 'mute', volume: 'volume', fade: 'fade', lowcut: 'lowcut', filter: 'sweep', echo: 'echo', reverb: 'reverb', stutter: 'stutter', brake: 'brake', reverse: 'reverse', silence: 'silence' };
export const ACTION_HELP = {
  mute: tx('Nothing plays here; echoes and reverbs still ring'), volume: tx('Plays at this level'), fade: tx('Goes down to silence, or comes up from it'),
  lowcut: tx('Takes the bass out: the change before a drop feels bigger'), filter: tx('A sweep: the lows leave little by little, or the highs close'), echo: tx('What plays here repeats and fades away after it: right on a last word'),
  reverb: tx('A large room around the sound'), stutter: tx('The first piece repeats, faster and faster if you put several'), brake: tx('Slows down until it stops, like a record'), reverse: tx('Plays backwards'), silence: tx('Everything stops, echoes too: one beat of it before a drop'),
};
const FRACTION = { 0.125: '1/8', 0.25: '1/4', 0.5: '1/2', 0.75: '3/4' };
const FADES = { out: tx('goes out'), in: tx('comes in') };
const SWEEPS = { up: tx('lows leave'), back: tx('lows come back'), down: tx('highs close'), open: tx('highs open') };
export function valueName(type, value) {
  if (value === undefined || value === null) return '';
  if (type === 'volume') return `${value > 0 ? '+' : ''}${value} dB`; if (type === 'fade') return FADES[value]; if (type === 'filter') return SWEEPS[value]; if (type === 'lowcut') return `${value} Hz`; if (type === 'reverb') return `${Math.round(value * 100)} %`;
  return FRACTION[value] ?? (value === 1 ? tx('1 beat') : tx`${value} beats`);
}
/** The values offered for an action. */
export const choices = (type) => ACTIONS[type].values ?? { volume: [6, 3, -3, -6, -9, -12, -18, -24], lowcut: [120, 180, 220, 300, 450, 700], reverb: [0.2, 0.4, 0.6, 0.8, 1] }[type] ?? [];

/** 17.1 = bar 17, beat 1. */
export function place(beat) {
  const b = Math.round(beat * 1000) / 1000; const whole = Math.floor(b + 1e-6); const bar = Math.floor(whole / 4) + 1; const n = ((whole % 4) + 4) % 4 + 1; const f = b - whole; const part = f < 0.004 ? '' : Math.abs(f - 0.5) < 0.004 ? '½' : Math.abs(f - 0.25) < 0.004 ? '¼' : Math.abs(f - 0.75) < 0.004 ? '¾' : `+${f.toFixed(2).slice(1)}`; return `${bar}.${n}${part}`;
}
/** 32 beats = 8 bars. */
export function lengthName(beats) { const b = Math.round(beats * 100) / 100; if (b >= 4 && Math.abs(b % 4) < 0.01) return b === 4 ? tx('1 bar') : tx`${b / 4} bars`; return b === 1 ? tx('1 beat') : FRACTION[b] ? tx`${FRACTION[b]} beat` : tx`${b} beats`; }

/** The colour of a key on the Camelot wheel, as in Reboxed. */
export const keyHue = (key) => { const k = parseKey(key); if (!k) return null; const c = toCamelot(k); return `hsl(${((Number.parseInt(c, 10) - 1) * 30 + 160) % 360} ${c.endsWith('A') ? '70% 52%' : '80% 66%'})`; };
export const keyPill = (key, fit = false) => (parseKey(key) ? h(`span.keypill${fit ? '.fit' : ''}`, { style: { '--key-c': keyHue(key) } }, toCamelot(parseKey(key))) : h('span.dim', {}, '–'));
