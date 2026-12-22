// What the DJ says, in French, from what it knows: the time of day, the vibe asked for, the next track,
// how it gets there. Short lines (a few seconds), several ways to say each thing.
import { energyOf } from './dj.js';

const pick = (list, rnd) => list[Math.floor(rnd() * list.length) % list.length];

/** A title as it is said: without "(Original Mix)", "[Extended]"… */
export function sayTitle(t) {
  return String(t ?? '').replace(/\s*[([][^)\]]*(mix|edit|version|remaster\w*|extended|radio|original|bootleg|vip)[^)\]]*[)\]]/gi, '').replace(/\s+/g, ' ').trim();
}
const artistOf = (t) => String(t.artist ?? '').split(/\s*(?:,|&| x | feat\.?| ft\.?)\s*/i)[0] || 'un artiste';

function dayPart(hour) {
  if (hour < 5) return ['Il est tard, mais on est encore là.', 'Nuit blanche ? Je m\'occupe de la musique.'];
  if (hour < 12) return ['Bonjour !', 'Salut, bien réveillé ?'];
  if (hour < 18) return ['Salut !', 'Yo !'];
  return ['Bonsoir !', 'Salut, bonne soirée !'];
}

/** The first words: who it is, what is coming. */
export function introLine({ track, vibe, count, hour = new Date().getHours(), rnd = Math.random }) {
  const hi = pick(dayPart(hour), rnd);
  const what = vibe && vibe !== 'un peu de tout' ? `On part sur ${vibe}.` : pick(['Je pioche dans ta collection.', 'Je mélange un peu de tout ce que t\'as.'], rnd);
  const first = pick([`On commence avec ${sayTitle(track.title)}, de ${artistOf(track)}.`, `Premier morceau : ${sayTitle(track.title)}, ${artistOf(track)}.`], rnd);
  return `${hi} C'est ton DJ Remashed. ${count > 50 ? `${count} morceaux dans ta collection. ` : ''}${what} ${first}`;
}

/** Said while the next track comes in. */
export function nextLine({ a, b, plan, rnd = Math.random }) {
  const tb = sayTitle(b.title); const ab = artistOf(b);
  if (plan.style === 'mashup') {
    const n = Math.abs(plan.shift ?? 0);
    const shift = n ? ` Je ${plan.shift > 0 ? 'monte' : 'descends'} sa voix d'${n === 1 ? 'un demi-ton' : `${n === 2 ? 'deux' : n} demi-tons`}.` : '';
    return pick([
      `Petit mashup : la voix de ${tb} sur l'instru de ${sayTitle(a.title)}.${shift}`,
      `Écoute ça : ${ab}, ${tb}, chanté par-dessus ${sayTitle(a.title)}.${shift}`,
      `Mashup ! ${tb} de ${ab} posé sur ${sayTitle(a.title)}.${shift}`,
    ], rnd);
  }
  const ea = energyOf(a); const eb = energyOf(b);
  const lines = [`${tb}, de ${ab}.`, `Voilà ${ab}, avec ${tb}.`, `Ensuite : ${tb}.`];
  if (ea != null && eb != null && eb - ea > 0.08) lines.push(`On monte d'un cran avec ${tb}.`, `Ça va taper : ${ab}, ${tb}.`);
  if (ea != null && eb != null && ea - eb > 0.08) lines.push(`On respire un peu avec ${tb}.`);
  if (b.genre && a.genre && b.genre !== a.genre) lines.push(`Changement de décor, un peu de ${b.genre} : ${tb}.`);
  if (b.key === a.key) lines.push(`Même tonalité, ça passe tout seul : ${tb}.`);
  return pick(lines, rnd);
}

/** When the listener asks for something else. */
export function vibeLine({ vibe, rnd = Math.random }) {
  return pick([`OK, on part sur ${vibe}.`, `Reçu : ${vibe}. Je te prépare ça.`, `Ça marche, ${vibe}.`], rnd);
}

/** When the collection has nothing for the request. */
export const emptyLine = 'Je ne trouve rien qui colle dans ta collection. Analyse tes morceaux dans Reboxed et réessaie.';

/** When none of the files can be read. */
export const unreadableLine = 'Je n\'arrive pas à lire tes morceaux. Vérifie que le disque est branché, puis relis la collection.';

/** When the tracks are on a drive that is not plugged in. */
export const offlineLine = (drive) => `Tes morceaux sont sur le disque ${drive}, et il n'est pas branché. Branche-le, puis relis la collection.`;
