// The launch intro: the logo draws itself (assets/logo-anim.webp: an animated WebP plays off the main thread, so it stays
// smooth while the app starts; the rest only moves with transform / opacity), the name rises, then the window shows
// (about 1.8 s, a click skips it). Turned off in the settings, and when the system asks for less motion.

/** @param {{word: [string, string, string], ms?: number}} o @returns {HTMLElement|null} */
export function playIntro({ word, ms = 1750 }) {
  if (document.querySelector('.intro') || matchMedia('(prefers-reduced-motion: reduce)').matches) return null;
  const el = document.createElement('div');
  el.className = 'intro';
  el.setAttribute('aria-hidden', 'true');
  const glow = document.createElement('div'); glow.className = 'intro-glow';
  const logo = document.createElement('img'); logo.className = 'intro-logo'; logo.src = 'assets/logo-anim.webp'; logo.alt = '';
  const name = document.createElement('div'); name.className = 'intro-word';
  const mid = document.createElement('b'); mid.textContent = word[1];
  name.append(word[0], mid, word[2]);
  el.append(glow, logo, name);
  let timer = null;
  const end = () => {
    clearTimeout(timer);
    el.classList.add('out');
    setTimeout(() => el.remove(), 450);
  };
  el.addEventListener('pointerdown', end, { once: true });
  document.body.append(el);
  timer = setTimeout(end, ms);
  return el;
}
