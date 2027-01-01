import { dialogs } from './dialogs.js';
import { COLORS, ORIGINAL, PREMADE, readable, toStyle } from './themes.js';
import { avatar, button, call, checkbox, confirmDialog, cover, el, empty, head, icon, length, paint, plural, toast, when } from './ui.js';

const root = document.getElementById('app');
const app = { profiles: [], configured: {}, profile: null, badge: null };
let visit = 0; // grows with each page, so that a slow answer never lands on the next page
let poll;

const base = () => `/profiles/${app.profile.id}`;
const names = { spotify: 'Spotify', youtube: 'YouTube Music', apple_music: 'Apple Music' };
const { openProfile, openTransfer, openSync, openChooser, openFix } = dialogs({ app, base, names, reload: () => render() });

const STATUS = {
  queued: ['Waiting to start', 'wait'], running: ['Transferring…', 'wait'], waiting_for_quota: ['Paused', 'wait'],
  done: ['Done', 'good'], done_with_errors: ['Some songs need fixing', 'bad'], failed: ['Did not work', 'bad'], cancelled: ['Cancelled', ''],
};
const SONG = {
  pending: ['Waiting', 'wait'], matched: ['Found, sending', 'wait'], added: ['Transferred', 'good'],
  no_match: ['Not found', 'bad'], failed: ['Refused', 'bad'], skipped: ['Left out', ''],
};
const REASON = {
  not_in_catalog: 'No similar song', low_confidence: 'Only similar songs', local_file: 'A file from your computer',
  not_a_song: 'Not a song', unavailable_at_source: 'No longer available', platform_error: 'The platform refused it', person_skipped: 'You left it out',
};
const status = ([text, cls]) => el('span', { cls: `status ${cls}` }, text);
const FREQUENCY = { daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly' };

// --- Pages ---
const PAGES = [
  ['library', 'Library', library], ['shared', 'Shared with me', shared], ['transfers', 'Transfers', transfers],
  ['fixes', 'Songs to fix', fixes], ['syncs', 'Automatic syncs', syncs], ['connections', 'Connections', connections],
  ['users', 'Users', users], ['themes', 'Themes', themes],
];

async function library() {
  const list = await call('GET', `${base()}/playlists`);
  const add = button('Save playlists', () => saveMore(), 'main');
  if (!list.length) return [head('Library'), empty('Nothing saved yet', 'Connect an account, then choose which playlists and likes to save.', add)];
  const groups = Map.groupBy(list, (p) => p.platform);
  return [head('Library', add), [...groups].map(([platform, items]) => el('section', {}, el('h2', {}, platform),
    el('div', { cls: 'grid' }, items.map((p) => tile(p, p.is_shared && 'Shared')))))];
}
// The saved cover, or the platform's own one for playlists saved by an older version.
const coverOf = (p) => cover(p.cover_hash ? `/api${base()}/playlists/${p.id}/cover?v=${p.cover_hash}` : p.cover_url, p.kind === 'likes');
const tile = (p, extra) => el('a', { cls: 'tile', href: `#/playlist/${p.id}` }, coverOf(p),
  el('b', {}, p.name), el('span', { cls: 'soft small' }, plural(p.saved_songs, 'song'), extra && ` · ${extra}`));

async function saveMore() {
  const list = (await call('GET', `${base()}/connections`)).filter((c) => c.status === 'active' && names[c.platform_id]);
  if (!list.length) { location.hash = '#/connections'; return; }
  await openChooser(list);
}

async function shared() {
  const list = await call('GET', `${base()}/shared`);
  if (!list.length) return [head('Shared with me'), empty('Nothing shared yet', 'When another user shares a playlist, it shows here with their picture.')];
  return [head('Shared with me'), [...Map.groupBy(list, (p) => p.owner_profile_id)].map(([id, items]) => el('section', {},
    el('h2', { cls: 'owner' }, avatar({ id, name: items[0].owner_name, picture_updated_at: items[0].owner_picture_updated_at }, 34), items[0].owner_name),
    el('div', { cls: 'grid' }, items.map((p) => tile(p, p.platform)))))];
}

async function playlist(id) {
  const p = await call('GET', `${base()}/playlists/${id}`);
  const selected = new Set();
  const count = el('span', { cls: 'grow' });
  const bar = el('div', { cls: 'row picked', hidden: true }, count,
    button('Transfer selected', () => openTransfer(p, [...selected]), 'main'),
    button('Clear', () => { selected.clear(); list.querySelectorAll('input').forEach((i) => { i.checked = false; }); update(); }));
  const update = () => { bar.hidden = !selected.size; count.textContent = `${plural(selected.size, 'song')} selected`; };
  const list = el('ol', { cls: 'songs' }, p.songs.map((s) => el('li', {},
    el('input', { type: 'checkbox', 'aria-label': `Select ${s.title ?? 'song'}`, onchange: (e) => { if (e.target.checked) selected.add(s.item_id); else selected.delete(s.item_id); update(); } }),
    el('span', { cls: 'num place' }, s.number), cover(s.cover_url),
    el('div', { cls: 'grow' }, el('div', { cls: 'cut' }, s.title ?? 'Unknown song'), el('div', { cls: 'soft small cut' }, s.artists ?? '', s.kind === 'unavailable' && ' · No longer available', s.kind === 'local_file' && ' · File from a computer')),
    el('div', { cls: 'soft small cut album-name' }, s.album ?? ''), el('span', { cls: 'num small' }, length(s.duration_ms)))));
  const file = (format, label) => el('a', { cls: 'btn', href: `/api${base()}/playlists/${id}/export.${format}`, download: '' }, label);
  const share = checkbox('Share with the other users', 'They can see this playlist and copy it.', {
    checked: p.is_shared, onchange: async (e) => {
      try { await call('PATCH', `${base()}/playlists/${id}`, { shared: e.target.checked }); toast(e.target.checked ? 'Shared with the other users' : 'No longer shared'); } catch (error) { e.target.checked = !e.target.checked; toast(error.message); }
    },
  });
  return [
    el('div', { cls: 'album' }, coverOf(p), el('div', {},
      el('p', { cls: 'soft small' }, p.platform, !p.is_mine && ` · ${p.profile_name}`), el('h1', {}, p.name),
      el('p', { cls: 'soft' }, `${plural(p.songs.length, 'song')} · Saved ${when(p.fetched_at)}`),
      el('div', { cls: 'row' }, button('Transfer', () => openTransfer(p), 'main'), button('Sync automatically', () => openSync(p)), file('xlsx', 'Excel'), file('csv', 'CSV')),
      p.is_mine && share,
      el('div', { cls: 'row small' }, p.platform_url && el('a', { href: p.platform_url, target: '_blank', rel: 'noreferrer' }, `Open in ${p.platform}`),
        p.is_mine && button('Update from the platform', async () => { await call('POST', `${base()}/playlists/${id}/refresh`); toast('The saved copy is up to date'); await render(); }, 'plain'),
        p.is_mine && button('Delete saved copy', () => confirmDialog('Delete this saved copy?', `“${p.name}” stays on ${p.platform}.${p.syncs ? ' Automatic syncs from it are deleted too.' : ''}`, 'Delete', async () => { await call('DELETE', `${base()}/playlists/${id}`); location.hash = '#/library'; }), 'plain')))),
    bar, p.songs.length ? list : empty('No songs here', 'This playlist is empty.'),
  ];
}

const counts = (t) => [t.added && `${t.added} transferred`, t.no_match && `${t.no_match} not found`, t.failed && `${t.failed} refused`, t.skipped && `${t.skipped} left out`].filter(Boolean).join(' · ');
const isActive = (t) => ['queued', 'running', 'waiting_for_quota'].includes(t.status);
const again = (list, seconds = 3) => { if (list.some((t) => ['queued', 'running'].includes(t.status))) poll = setTimeout(() => render(true), seconds * 1000); };

async function transfers() {
  const list = await call('GET', `${base()}/transfers`);
  again(list);
  if (!list.length) return [head('Transfers'), empty('No transfers yet', 'Open a playlist and press Transfer.', el('a', { cls: 'btn main', href: '#/library' }, 'Go to the library'))];
  return [head('Transfers'), el('div', { cls: 'list' }, list.map((t) => el('a', { cls: 'item', href: `#/transfer/${t.id}` },
    el('div', { cls: 'grow' }, el('b', {}, t.playlist_name ?? 'Older transfer'), el('div', { cls: 'soft small' }, `${t.from_platform} to ${t.to_platform} · ${when(t.created_at)}${t.was_automatic ? ' · Automatic' : ''}`),
      el('div', { cls: 'small' }, counts(t) || (isActive(t) ? '' : 'Nothing new'))), status(STATUS[t.status]))))];
}

async function transfer(id) {
  const t = await call('GET', `${base()}/transfers/${id}`);
  again([t], 2);
  const done = t.total - t.songs.filter((s) => ['pending', 'matched'].includes(s.status)).length;
  const paused = t.status === 'waiting_for_quota';
  return [
    head(t.playlist_name ?? 'Older transfer',
      t.to_url && t.added > 0 && el('a', { cls: 'btn main', href: t.to_url, target: '_blank', rel: 'noreferrer' }, `Open in ${names[t.to_platform_id]}`),
      t.failed > 0 && !isActive(t) && button('Try refused songs again', async () => { await call('POST', `${base()}/transfers/${id}/retry`); await render(); }),
      isActive(t) && button('Cancel', () => confirmDialog('Cancel this transfer?', 'Songs that were already sent stay where they are.', 'Cancel transfer', async () => { await call('POST', `${base()}/transfers/${id}/cancel`); await render(); }))),
    el('p', {}, status(STATUS[t.status]), el('span', { cls: 'soft' }, ` · ${names[t.from_platform_id]} to ${names[t.to_platform_id]}${t.is_reversed ? ' · Inverted order' : ''}`)),
    isActive(t) && el('p', {}, el('progress', { max: t.total || 1, value: done, 'aria-label': 'Progress' }), el('span', { cls: 'soft small' }, `${done} of ${t.total}`)),
    (t.error || paused) && el('div', { cls: 'note' }, t.error, paused && ` It continues by itself after ${when(t.resume_after)}${app.isWeb ? ', the next time the app wakes up' : ', while the app is open'}.`),
    t.cover_status === 'copied' && el('p', { cls: 'soft' }, 'The cover was copied too.'),
    t.cover_status === 'failed' && el('div', { cls: 'note row' }, el('span', { cls: 'grow' }, `The cover was not copied. ${t.cover_error}`),
      !isActive(t) && button('Try the cover again', async () => { await call('POST', `${base()}/transfers/${id}/cover`); await render(); })),
    el('p', { cls: 'soft' }, counts(t) || (isActive(t) ? '' : 'Every song was already there.')),
    el('ol', { cls: 'songs result' }, t.songs.map((s) => el('li', {}, el('span', { cls: 'num' }, s.number),
      el('div', { cls: 'grow' }, el('div', { cls: 'cut' }, s.title ?? 'Unknown song'), el('div', { cls: 'soft small cut' }, s.artist ?? '')),
      el('div', { cls: 'small cut soft found' }, s.matched_title ? el('a', { href: s.matched_link, target: '_blank', rel: 'noreferrer' }, s.matched_title) : REASON[s.reason] ?? ''),
      ['no_match', 'failed'].includes(s.status) ? button('Fix', () => openFix(s.item_id))
        : s.status === 'skipped' && !['failed', 'cancelled'].includes(t.status) ? button('Try again', () => tryAgain(s.item_id)) : status(SONG[s.status])))),
  ];
}

// Brings a skipped song back and opens the window to choose or paste the right one.
async function tryAgain(itemId) {
  await call('POST', `${base()}/left-out/${itemId}/retry`);
  await render(true);
  await openFix(itemId);
}

async function fixes() {
  const [list, leftOut] = await Promise.all([call('GET', `${base()}/fixes`), call('GET', `${base()}/left-out`)]);
  setBadge(list.length);
  const out = leftOut.length > 0 && el('section', {}, el('h2', {}, 'Left out'), el('p', { cls: 'soft' }, 'You left these songs out. Press Try again to choose the right one after all.'),
    el('div', { cls: 'list' }, leftOut.map((s) => el('div', { cls: 'item' }, el('div', { cls: 'grow' }, el('b', {}, s.title), ' ', el('span', { cls: 'soft' }, s.artist ?? ''),
      el('div', { cls: 'soft small' }, `${s.playlist_name ?? 'Older transfer'} to ${names[s.to_platform_id]}`)), button('Try again', () => tryAgain(s.item_id))))));
  if (!list.length) return [head('Songs to fix'), empty('Nothing to fix', 'Songs that are not found in a transfer or a sync show here.'), out];
  return [head('Songs to fix'), el('p', { cls: 'soft' }, 'A song you fix is sent right away. Your choice is remembered for later transfers and syncs.'),
    el('section', { cls: 'list' }, list.map((s) => el('div', { cls: 'item' }, el('div', { cls: 'grow' }, el('b', {}, s.title ?? 'Unknown song'), ' ', el('span', { cls: 'soft' }, s.artist ?? ''),
      el('div', { cls: 'soft small' }, `${s.playlist_name ?? 'Older transfer'} to ${names[s.to_platform_id]} · ${REASON[s.reason] ?? ''}`)),
    button(s.suggestions ? `See ${plural(s.suggestions, 'similar song')}` : 'Search', () => openFix(s.item_id))))), out];
}

async function syncs() {
  const list = await call('GET', `${base()}/syncs`);
  if (!list.length) return [head('Automatic syncs'), empty('No automatic syncs yet', 'Open a playlist and press Sync automatically.', el('a', { cls: 'btn main', href: '#/library' }, 'Go to the library'))];
  const order = (s) => (s.update_mode === 'add_new' ? 'New songs only' : s.is_reversed ? 'Inverted order' : 'Same order');
  const act = (method, path, body, text) => async () => { await call(method, `${base()}/syncs/${path}`, body); if (text) toast(text); await render(); };
  return [head('Automatic syncs'), el('p', { cls: 'soft' }, app.isWeb ? 'The app wakes up every two hours and runs the syncs that are due.' : 'Syncs run while the app is open. One that was missed runs the next time you open it.'),
    el('div', { cls: 'list' }, list.map((s) => el('div', { cls: 'item' }, el('div', { cls: 'grow' }, el('b', {}, s.playlist),
      el('div', { cls: 'soft small' }, `${names[s.from_platform]} to ${names[s.to_platform]}${s.to_kind === 'likes' ? ' likes' : ''} · ${FREQUENCY[s.frequency]} · ${order(s)}${s.remove_missing ? ' · Also removes songs' : ''}${s.copy_cover ? ' · Copies the cover' : ''}`),
      el('div', { cls: 'small' }, s.is_enabled ? `Next: ${when(s.next_run_at)}` : 'Paused', s.last_status && ` · Last: ${STATUS[s.last_status][0]}`), s.problem && el('div', { cls: 'error small' }, s.problem)),
    el('div', { cls: 'row' }, s.is_enabled && button('Sync now', act('POST', `${s.id}/run`, null, 'The sync is starting')), button('Change', () => openSync(null, s)),
      button(s.is_enabled ? 'Pause' : 'Resume', act('PATCH', s.id, { enabled: !s.is_enabled })),
      button('Delete', () => confirmDialog('Delete this sync?', 'The songs it already copied stay where they are.', 'Delete', act('DELETE', s.id)))))))];
}

async function connections() {
  const list = await call('GET', `${base()}/connections`);
  return [head('Connections'), el('p', { cls: 'soft' }, `These accounts belong to ${app.profile.name}.`), el('div', { cls: 'list' }, list.map((c) => {
    const connect = (label) => el('a', { cls: 'btn main', href: `/connect/${c.platform_id}?profile=${app.profile.id}` }, label);
    const later = !(c.platform_id in app.configured);
    const noKeys = !later && !app.configured[c.platform_id];
    const on = c.status === 'active';
    const off = () => confirmDialog(`Disconnect ${c.platform}?`, `This deletes the saved copies of this user's ${c.platform} playlists and the syncs that copy from them. Nothing changes on ${c.platform}.`, 'Disconnect', async () => { await call('DELETE', `${base()}/connections/${c.platform_id}`); await render(); });
    return el('div', { cls: 'item' }, el('div', { cls: 'grow' }, el('b', {}, c.platform), el('div', { cls: 'soft small' },
      later ? 'Planned for a later version' : noKeys ? 'The keys are missing. Run the setup again to add them.' : on ? `${c.display_name}${c.sign_in_again_by ? ` · Sign in again by ${when(c.sign_in_again_by)}` : ''}` : c.status === 'needs_sign_in' ? 'The sign-in has ended. Sign in again to continue.' : 'Not connected')),
    !later && !noKeys && el('div', { cls: 'row' }, on && button('Save playlists', () => openChooser([c]), 'main'), on ? button('Disconnect', off) : connect(c.status === 'needs_sign_in' ? 'Sign in again' : 'Connect')));
  }))];
}

// --- Users ---
function users() {
  const full = app.profiles.length >= app.maxProfiles;
  return [head('Users', !full && button('Add user', () => openProfile(), 'main')),
    el('p', { cls: 'soft' }, `${app.profiles.length} of ${app.maxProfiles} users. Each one has its own accounts, playlists and theme.`),
    el('div', { cls: 'list' }, app.profiles.map((p) => el('div', { cls: 'item' }, avatar(p, 48),
      el('div', { cls: 'grow' }, el('b', {}, p.name), el('div', { cls: 'soft small' }, p.id === app.profile.id ? 'You are here' : '')),
      el('div', { cls: 'row' }, p.id !== app.profile.id && button('Switch to', () => pick(p)), button('Edit', () => openProfile(p))))))];
}

// --- Themes ---
const original = () => ORIGINAL[matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'];
const premadeColors = (id) => PREMADE.find((t) => t.id === id)?.colors;
const currentColors = () => app.profile.theme_colors ?? premadeColors(app.profile.theme);

// On the page where the user is chosen, the last used theme stays.
function applyTheme() {
  if (!app.profile) return;
  const colors = currentColors();
  const style = colors ? toStyle(colors) : null;
  paint(document.documentElement, style);
  try { if (style) localStorage.setItem('theme', JSON.stringify(style)); else localStorage.removeItem('theme'); } catch { /* it only makes the next start smoother */ }
}
const preview = (colors) => paint(el('div', { cls: 'preview', 'aria-hidden': 'true' },
  el('div', { cls: 'left' }, [1, 2, 3, 4].map(() => el('i'))),
  el('div', { cls: 'right' }, el('b', {}, 'Road Trip'), el('div', { cls: 'art' }, el('span'), el('span')), el('span', { cls: 'press' }, 'Transfer'))), toStyle(colors));

async function themes(id) {
  const own = await call('GET', `${base()}/themes`);
  if (id) return themeEditor(own.find((t) => t.id === Number(id)));
  const inUse = (t) => (t.colors && t.own ? t.id === app.profile.theme_id : !app.profile.theme_id && t.id === app.profile.theme);
  const card = (t) => el('div', { cls: `theme ${inUse(t) ? 'on' : ''}` }, preview(t.colors ?? original()), el('b', {}, t.name),
    t.id === 'red' && !t.own && el('span', { cls: 'soft small' }, 'Light or dark, like your device'),
    el('div', { cls: 'row' }, inUse(t) ? el('span', { cls: 'status good grow' }, 'In use') : button('Use', async () => { await call('PUT', `${base()}/theme`, t.own ? { themeId: t.id } : { premade: t.id }); await render(true); }, 'main'),
      t.own && el('a', { cls: 'btn', href: `#/themes/${t.id}` }, 'Edit'),
      t.own && button('Delete', () => confirmDialog(`Delete “${t.name}”?`, 'This cannot be undone.', 'Delete', async () => { await call('DELETE', `${base()}/themes/${t.id}`); await render(true); }), 'plain')));
  return [head('Themes', el('a', { cls: 'btn main', href: '#/themes/new' }, 'Make a theme')),
    el('p', { cls: 'soft' }, `The theme you choose is only for ${app.profile.name}.`),
    el('section', {}, el('div', { cls: 'themes' }, PREMADE.map(card))),
    own.length > 0 && el('section', {}, el('h2', {}, 'Your themes'), el('div', { cls: 'themes' }, own.map((t) => card({ ...t, own: true }))))];
}

// The whole page shows the colours while they are being chosen. Leaving without saving brings back the theme in use.
function themeEditor(theme) {
  const colors = { ...(theme?.colors ?? currentColors() ?? original()) };
  const name = el('input', { type: 'text', id: 'theme-name', maxlength: 40, required: true, value: theme?.name ?? '', placeholder: 'My theme', autocomplete: 'off' });
  const problem = el('p', { cls: 'error', role: 'alert' });
  const inputs = COLORS.map(([key, label, hint]) => [key, el('input', { type: 'color', value: colors[key], oninput: (e) => { colors[key] = e.target.value; show(); } }), label, hint]);
  const show = () => {
    paint(document.documentElement, toStyle(colors));
    problem.textContent = readable(colors) ? '' : 'The text is too close to the background to read. Make one of them lighter or darker.';
  };
  const start = el('select', { id: 'start', onchange: (e) => { Object.assign(colors, premadeColors(e.target.value) ?? original()); for (const [key, input] of inputs) input.value = colors[key]; show(); } },
    el('option', { value: '' }, theme ? 'Its own colours' : 'The theme in use'), PREMADE.map((t) => el('option', { value: t.id }, t.name)));
  start.addEventListener('change', () => { start.options[0].disabled = true; });
  queueMicrotask(show);
  return el('form', { cls: 'editor', onsubmit: async (event) => {
    event.preventDefault();
    if (!readable(colors)) return;
    const body = { name: name.value, colors };
    try {
      if (theme) await call('PATCH', `${base()}/themes/${theme.id}`, body); else await call('POST', `${base()}/themes`, body);
      toast(theme ? 'The theme is saved' : 'The theme is saved and in use');
      location.hash = '#/themes';
    } catch (error) { problem.textContent = error.message; }
  } }, head(theme ? 'Edit theme' : 'Make a theme'), el('p', { cls: 'soft' }, 'The page shows your colours as you choose them. Nothing is saved until you press Save.'),
  el('p', {}, el('label', { cls: 'label', for: 'theme-name' }, 'Name'), name),
  el('p', {}, el('label', { cls: 'label', for: 'start' }, 'Start from'), start),
  el('div', { cls: 'colors' }, inputs.map(([, input, label, hint]) => el('label', {}, input, el('span', {}, label, hint && el('span', { cls: 'soft small' }, el('br'), hint))))),
  problem, el('div', { cls: 'row' }, el('button', { cls: 'btn main' }, 'Save'), el('a', { cls: 'btn', href: '#/themes' }, 'Cancel')));
}

// --- Frame ---
function choose(editing = false) {
  return el('div', { cls: 'choose' }, el('h1', {}, editing ? 'Who do you want to edit?' : 'Who is listening?'), el('div', { cls: 'choose-list' },
    app.profiles.map((p) => el('button', { type: 'button', cls: 'person', onclick: () => (editing ? openProfile(p) : pick(p)) }, avatar(p, 130), p.name)),
    app.profiles.length < app.maxProfiles && el('button', { type: 'button', cls: 'person', onclick: () => openProfile() }, el('span', { cls: 'avatar add', 'aria-hidden': 'true', style: ['--size', '130px'] }, '+'), 'Add user')),
  app.profiles.length > 0 && button(editing ? 'Done' : 'Edit users', () => root.replaceChildren(choose(!editing))));
}
function pick(profile) {
  app.profile = profile;
  app.badge = null;
  sessionStorage.setItem('profile', profile.id);
  if (location.hash === '#/library') render(); else location.hash = '#/library';
}
function setBadge(n) {
  app.badge = n;
  const node = document.querySelector('.badge');
  if (node) { node.textContent = n; node.hidden = !n; }
}
function frame(page, content) {
  return el('div', { cls: 'layout' }, el('div', { cls: 'side' }, el('div', { cls: 'brand' }, el('span', { cls: 'logo' }, icon('transfers')), 'The Chairman & The Fool'),
    el('nav', { 'aria-label': 'Main' }, PAGES.map(([id, label]) => el('a', { href: `#/${id}`, cls: id === page ? 'on' : '', 'aria-current': id === page ? 'page' : null }, icon(id), el('span', {}, label),
      id === 'fixes' && el('span', { cls: 'badge', hidden: !app.badge }, app.badge ?? 0)))),
    el('button', { type: 'button', cls: 'me', 'aria-label': `${app.profile.name}: user options`, onclick: () => openProfile(app.profile) }, avatar(app.profile, 36), el('span', {}, el('b', {}, app.profile.name), el('br'), el('span', { cls: 'soft small' }, 'Edit or switch')))),
  el('main', {}, content));
}

async function render(quiet = false) {
  const mine = ++visit;
  clearTimeout(poll);
  const [, page = 'library', id] = location.hash.split('/');
  const state = await call('GET', '/state').catch((error) => ({ error }));
  if (mine !== visit) return;
  if (state.error) { root.replaceChildren(empty('The app could not open', state.error.message, button('Try again', () => render()))); return; }
  Object.assign(app, state);
  app.profile = app.profiles.find((p) => p.id === Number(sessionStorage.getItem('profile'))) ?? null;
  applyTheme();
  if (!app.profile) { root.replaceChildren(choose()); return; }

  const section = { playlist: 'library', transfer: 'transfers' }[page] ?? page;
  const show = { playlist: () => playlist(id), transfer: () => transfer(id), themes: () => themes(id) }[page] ?? PAGES.find((p) => p[0] === page)?.[2] ?? library;
  if (!quiet) root.replaceChildren(frame(section, el('p', { cls: 'loading' }, 'Loading…')));
  let content;
  try { content = await show(); } catch (error) { content = empty('This did not open', error.message, button('Try again', () => render())); }
  if (mine !== visit) return;
  const y = scrollY;
  root.replaceChildren(frame(section, content));
  if (quiet) scrollTo(0, y);
  // On a phone the menu is a row that scrolls sideways.
  const side = document.querySelector('.side');
  side.scrollLeft = (side.querySelector('a.on')?.offsetLeft ?? 0) - 60;
  if (app.badge == null || page === 'transfer') call('GET', `${base()}/fixes`).then((l) => mine === visit && setBadge(l.length)).catch(() => {});
}

// Coming back from a platform's sign-in page.
const back = new URLSearchParams(location.search);
if (back.size) {
  if (back.get('profile')) sessionStorage.setItem('profile', back.get('profile'));
  if (back.get('connected')) toast(`${names[back.get('connected')]} is connected. Now choose what to save.`);
  if (back.get('cancelled')) toast('The sign-in was cancelled.');
  if (back.get('problem')) toast(back.get('problem'));
  history.replaceState(null, '', `/${location.hash}`);
}
addEventListener('hashchange', () => { scrollTo(0, 0); render(); });
render();
