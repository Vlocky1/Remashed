// What can be done to the sound at a chosen place of a mashup: an action sits on a lane, on a whole track
// or on the master, starts on a beat, lasts some beats and has at most one value. The same list serves the
// editor, the sound, the AI and the MCP server.

/**
 * kind: 'time' (what plays is taken elsewhere: roll, reverse, vinyl stop), 'level', 'tone', 'space'.
 * Two actions of the same kind 'time' never overlap on a lane, nor two of the same type.
 */
export const ACTIONS = {
  mute: { kind: 'level', len: 4, what: 'nothing plays; echoes and reverbs still ring' },
  volume: { kind: 'level', len: 8, value: -6, min: -36, max: 6, unit: 'dB', what: 'plays at this level (dB)' },
  fade: { kind: 'level', len: 8, value: 'out', values: ['out', 'in'], what: 'goes down to silence, or comes up from it' },
  lowcut: { kind: 'tone', len: 8, value: 220, min: 60, max: 800, unit: 'Hz', what: 'bass out: nothing under this frequency (Hz)' },
  filter: { kind: 'tone', len: 16, value: 'up', values: ['up', 'back', 'down', 'open'], what: 'a sweep: up = the lows leave little by little, back = they come back, down = the highs close, open = they open' },
  echo: { kind: 'space', len: 1, value: 0.75, values: [0.25, 0.5, 0.75, 1], unit: 'beat', what: 'what plays here repeats and fades after it (time between two repeats, in beats)' },
  reverb: { kind: 'space', len: 4, value: 0.4, min: 0.1, max: 1, what: 'a large room around the sound (amount)' },
  stutter: { kind: 'time', len: 2, value: 0.5, values: [2, 1, 0.5, 0.25, 0.125], unit: 'beat', what: 'roll: the first piece of this length (beats) repeats' },
  brake: { kind: 'time', len: 2, what: 'vinyl stop: slows down until it stops' },
  reverse: { kind: 'time', len: 4, what: 'plays backwards' },
  silence: { kind: 'level', len: 1, what: 'everything stops, echoes too: right before a drop' },
};
export const ACTION_TYPES = Object.keys(ACTIONS);

/** The value of an action, checked: the usual one when none is given, an error when it makes no sense. */
export function actionValue(type, value) {
  const a = ACTIONS[type];
  if (a.value === undefined) return null;
  if (value === undefined || value === null || value === '') return a.value;
  if (a.values) {
    const v = typeof a.values[0] === 'number' ? Number(value) : String(value);
    if (!a.values.includes(v)) throw new Error(`${type}: value must be one of ${a.values.join(', ')}`);
    return v;
  }
  const n = Number(value);
  if (!Number.isFinite(n)) throw new Error(`${type}: value must be a number`);
  return Math.min(a.max, Math.max(a.min, Math.round(n * 100) / 100));
}
