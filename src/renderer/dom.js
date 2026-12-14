// Tiny DOM helper: h('div.cls#id', {attrs, on…}, children…)
export function h(tag, attrs = {}, ...children) {
  const m = /^([a-z0-9]+)?((?:[.#][\w-]+)*)$/i.exec(tag) ?? [];
  const el = document.createElement(m[1] || 'div');
  for (const part of (m[2] || '').match(/[.#][\w-]+/g) ?? []) {
    if (part[0] === '.') el.classList.add(part.slice(1)); else el.id = part.slice(1);
  }
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}

let toastEl = null; let toastTimer = null;
export function toast(text, { bad = false, ms = 3200 } = {}) {
  toastEl?.remove();
  toastEl = h('div.toast', {}, text);
  if (bad) toastEl.classList.add('bad');
  document.body.append(toastEl);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl?.remove(), ms);
}

export function modal(title, body, actions = []) {
  const back = h('div.overlay');
  const close = () => back.remove();
  const box = h('div.dialog', {}, h('h2', {}, title), h('div.dialog-body', {}, body),
    h('div.dialog-buttons', {}, ...actions.map((a) => h(`button${a.primary ? '.primary' : ''}`, { onclick: async () => { if ((await a.run?.(close)) !== false) close(); } }, a.label)), h('button', { onclick: close }, 'Fermer')));
  back.append(box);
  back.addEventListener('mousedown', (e) => { if (e.target === back) close(); });
  document.body.append(back);
  return { close, box };
}
