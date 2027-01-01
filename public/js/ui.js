// Small helpers. Text always goes in as text, never as HTML.
export function el(tag, props = {}, ...children) {
  const svg = ['svg', 'path'].includes(tag);
  const node = svg ? document.createElementNS('http://www.w3.org/2000/svg', tag) : document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value == null || value === false) continue;
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key === 'style') node.style.setProperty(...value);
    else if (['value', 'checked', 'disabled'].includes(key)) node[key] = value;
    else node.setAttribute(key === 'cls' ? 'class' : key, value === true ? '' : value);
  }
  node.append(...children.flat(3).filter((c) => c != null && c !== false));
  return node;
}

const PATHS = {
  users: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM4 21c0-4.5 3-7 8-7s8 2.5 8 7',
  themes: 'M12 3s7 7.2 7 11.5a7 7 0 0 1-14 0C5 10.2 12 3 12 3ZM12 18a3.5 3.5 0 0 1-3.5-3.5',
  library: 'M9 18V6l11-2v12M9 18a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0ZM20 16a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0Z',
  shared: 'M8 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7ZM2 20c0-4 2.5-6 6-6s6 2 6 6M16 4.5a3.5 3.5 0 0 1 0 6.5M18 14.5c2.5.8 4 2.7 4 5.5',
  transfers: 'M4 8h15l-4-4M20 16H5l4 4',
  fixes: 'M12 8v5M12 16.5v.1M12 3 2.5 20h19Z',
  syncs: 'M20 11a8 8 0 0 0-14.5-4L3 9.5M3 4v5.5h5.5M4 13a8 8 0 0 0 14.5 4l2.5-2.5M21 20v-5.5h-5.5',
  connections: 'M9 15l6-6M10 6.5l2-2a5 5 0 0 1 7 7l-2 2M14 17.5l-2 2a5 5 0 0 1-7-7l2-2',
  heart: 'M12 20S3.5 15 3.5 8.8A4.7 4.7 0 0 1 12 6.5a4.7 4.7 0 0 1 8.5 2.3C20.5 15 12 20 12 20Z',
};
// Gives a part of the page a theme's colours. Without a style the original colours come back.
export function paint(node, style) {
  for (const name of [...node.style]) if (!style || !(name in style)) node.style.removeProperty(name);
  for (const [name, value] of Object.entries(style ?? {})) node.style.setProperty(name, value);
  return node;
}

export const icon = (name) => el('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' }, el('path', { d: PATHS[name] }));

export async function call(method, path, body) {
  let response;
  const raw = body instanceof Blob;
  try {
    response = await fetch(`/api${path}`, {
      method, headers: body ? { 'content-type': raw ? body.type : 'application/json' } : {}, body: raw ? body : body && JSON.stringify(body),
    });
  } catch {
    throw new Error('The app is not answering. Check the internet connection, or that its window is still open on the PC.');
  }
  if (response.status === 401) { location.href = '/login'; return new Promise(() => {}); }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Something unexpected went wrong.');
  return data;
}

let timer;
export function toast(text) {
  const box = document.getElementById('toast');
  box.textContent = text;
  box.classList.add('on');
  clearTimeout(timer);
  timer = setTimeout(() => box.classList.remove('on'), 5000);
}

// A button that waits for its work, and shows what went wrong.
export function button(label, work, cls = '') {
  const node = el('button', { type: 'button', cls: `btn ${cls}` }, label);
  node.addEventListener('click', async () => {
    node.disabled = true;
    try { await work(); } catch (error) { toast(error.message); } finally { node.disabled = false; }
  });
  return node;
}

// Opens a dialog. onSave may throw, and its message then shows inside the dialog.
export function openDialog({ title, body, save, onSave, cancel = 'Cancel' }) {
  const dialog = document.getElementById('dialog');
  const problem = el('p', { cls: 'error', role: 'alert' });
  const submit = save && el('button', { cls: 'btn main' }, save);
  const form = el('form', {
    onsubmit: async (event) => {
      event.preventDefault();
      submit.disabled = true;
      problem.textContent = '';
      try { await onSave(); if (dialog.firstChild === form) dialog.close(); } catch (error) { problem.textContent = error.message; } finally { submit.disabled = false; }
    },
  }, el('h2', { id: 'dialog-title' }, title), body, problem,
  el('footer', {}, el('button', { type: 'button', cls: 'btn', onclick: () => dialog.close() }, cancel), submit));
  dialog.setAttribute('aria-labelledby', 'dialog-title');
  dialog.replaceChildren(form);
  if (!dialog.open) dialog.showModal();
  return dialog;
}
export const confirmDialog = (title, text, save, onSave) => openDialog({ title, body: el('p', {}, text), save, onSave });

export function radios(name, label, options, value, onchange) {
  return el('fieldset', {}, el('legend', {}, label), options.map(([id, text, hint]) => el('label', { cls: 'option' },
    el('input', { type: 'radio', name, value: id, checked: id === value, onchange: () => onchange?.(id) }),
    el('span', {}, text, hint && el('span', { cls: 'soft small' }, el('br'), hint)))));
}
export const checkbox = (label, hint, props = {}) => el('label', { cls: 'option' }, el('input', { type: 'checkbox', ...props }),
  el('span', {}, label, hint && el('span', { cls: 'soft small' }, el('br'), hint)));
export const chosen = (root, name) => root.querySelector(`input[name="${name}"]:checked`)?.value;

export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const length = (ms) => (ms == null ? '' : `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`);
export const when = (date) => (date ? new Date(date).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '');
export const avatar = (profile, size = 40) => {
  const at = profile.picture_updated_at;
  return at
    ? el('img', { cls: 'avatar', alt: '', src: `/api/profiles/${profile.id}/picture?v=${Date.parse(at)}`, style: ['--size', `${size}px`] })
    : el('span', { cls: 'avatar', 'aria-hidden': 'true', style: ['--size', `${size}px`] }, [...profile.name][0].toUpperCase());
};
export const cover = (url, likes) => (url && !likes
  ? el('img', { cls: 'cover', src: url, alt: '', loading: 'lazy' })
  : el('div', { cls: `cover ${likes ? 'likes' : ''}` }, icon(likes ? 'heart' : 'library')));
export const empty = (title, text, action) => el('div', { cls: 'empty' }, el('h2', {}, title), el('p', {}, text), action);
export const head = (title, ...actions) => el('div', { cls: 'head' }, el('h1', {}, title), el('div', { cls: 'row' }, actions));
