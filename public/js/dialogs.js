import { button, call, checkbox, chosen, confirmDialog, el, length, openDialog, plural, radios, toast } from './ui.js';

const SIDE = 512; // pixels

// Crops a picture to a square and makes it small enough for the database.
async function shrink(file) {
  const picture = await createImageBitmap(file).catch(() => { throw new Error('This picture could not be opened. Try a JPEG or PNG.'); });
  const size = Math.min(picture.width, picture.height);
  const canvas = Object.assign(document.createElement('canvas'), { width: SIDE, height: SIDE });
  canvas.getContext('2d').drawImage(picture, (picture.width - size) / 2, (picture.height - size) / 2, size, size, 0, 0, SIDE, SIDE);
  return new Promise((resolve) => { canvas.toBlob(resolve, 'image/jpeg', 0.88); });
}

export function dialogs({ app, base, names, reload }) {
  function openProfile(profile) {
    const mine = profile && profile.id === app.profile?.id;
    const name = el('input', { type: 'text', id: 'name', maxlength: 40, required: true, value: profile?.name ?? '', autocomplete: 'off' });
    const file = el('input', { type: 'file', id: 'picture', accept: 'image/jpeg,image/png,image/webp' });
    const remove = () => confirmDialog(`Delete ${profile.name}?`, 'This also deletes this user\'s connections, saved playlists, syncs and history. Nothing changes on the platforms.', 'Delete user', async () => {
      await call('DELETE', `/profiles/${profile.id}`);
      if (mine) sessionStorage.removeItem('profile');
      await reload();
    });
    const noPicture = checkbox('Remove the picture');
    openDialog({
      title: profile ? 'Edit user' : 'New user', save: 'Save',
      body: [el('p', {}, el('label', { cls: 'label', for: 'name' }, 'Name'), name), el('p', {}, el('label', { cls: 'label', for: 'picture' }, 'Picture (optional)'), file),
        profile?.picture_updated_at && noPicture,
        profile && el('div', { cls: 'row' }, mine && button('Switch user', () => { sessionStorage.removeItem('profile'); document.getElementById('dialog').close(); reload(); }), mine && app.isWeb && button('Sign out', async () => { await fetch('/logout', { method: 'POST' }); location.href = '/login'; }), button('Delete user', remove, 'plain'))],
      onSave: async () => {
        const picture = file.files[0] && await shrink(file.files[0]);
        const saved = profile ? await call('PATCH', `/profiles/${profile.id}`, { name: name.value }) : await call('POST', '/profiles', { name: name.value });
        if (!picture && noPicture.firstChild.checked) await call('DELETE', `/profiles/${saved.id}/picture`);
        if (picture) await call('PUT', `/profiles/${saved.id}/picture`, picture);
        if (!profile) { sessionStorage.setItem('profile', saved.id); location.hash = '#/connections'; }
        await reload();
      },
    });
  }

  // Which playlists and likes to save, and then the progress.
  async function openChooser(connections) {
    let connection = connections[0];
    const box = el('div', {}, el('p', { cls: 'soft' }, 'Loading your playlists…'));
    const load = async () => {
      const wanted = connection;
      box.replaceChildren(el('p', { cls: 'soft' }, 'Loading your playlists…'));
      try {
        const list = await call('GET', `${base()}/platforms/${connection.platform_id}/playlists`);
        if (wanted !== connection) return;
        const all = el('input', { type: 'checkbox', onchange: () => box.querySelectorAll('.pick-list input').forEach((i) => { i.checked = all.checked; }) });
        box.replaceChildren(el('label', { cls: 'option' }, all, el('b', {}, 'Choose all')), el('div', { cls: 'pick-list' }, list.map((p) => checkbox(p.name,
          [p.kind === 'likes' ? 'Your likes' : p.ownerName, p.itemCount != null && plural(p.itemCount, 'song'), p.saved && 'Already saved, will be updated'].filter(Boolean).join(' · '), { value: p.id, checked: p.saved }))));
      } catch (error) { if (wanted === connection) box.replaceChildren(el('p', { cls: 'error' }, error.message)); }
    };
    const select = connections.length > 1 && el('p', {}, el('label', { cls: 'label', for: 'from' }, 'Account'), el('select', { id: 'from', onchange: (e) => { connection = connections.find((c) => c.platform_id === e.target.value); load(); } },
      connections.map((c) => el('option', { value: c.platform_id }, c.platform))));
    openDialog({
      title: connections.length > 1 ? 'Save playlists' : `Save from ${connection.platform}`, body: [select, box], save: 'Save',
      onSave: async () => {
        const ids = [...box.querySelectorAll('.pick-list input:checked')].map((i) => i.value);
        showProgress(await call('POST', `${base()}/platforms/${connection.platform_id}/save`, { ids }));
      },
    });
    await load();
  }

  function showProgress(job) {
    const bar = el('progress', { max: 1, value: 0, 'aria-label': 'Progress' });
    const text = el('p', { cls: 'soft' });
    const problems = el('div', {});
    const body = el('div', {}, bar, text, problems);
    openDialog({ title: 'Saving', body, cancel: 'Close' });
    const show = async () => {
      bar.max = job.total || 1;
      bar.value = job.done;
      text.textContent = job.finished ? `${plural(job.done - job.errors.length < 0 ? 0 : job.done - job.errors.length, 'playlist')} saved.` : `${job.done} of ${job.total}${job.current ? ` · ${job.current}` : ''}`;
      problems.replaceChildren(...job.errors.map((e) => el('p', { cls: 'error' }, e)));
      if (job.finished) { if (!/playlist\//.test(location.hash)) location.hash = '#/library'; await reload(); return; }
      setTimeout(async () => { try { job = await call('GET', `/jobs/${job.id}`); show(); } catch (error) { text.textContent = error.message; } }, 1000);
    };
    show();
  }

  const targets = async (playlist) => (await call('GET', `${base()}/connections`))
    .filter((c) => c.status === 'active' && app.configured[c.platform_id] && !(playlist.is_mine && c.platform_id === playlist.platform_id));
  const noTarget = () => openDialog({ title: 'Connect another platform first', body: el('p', {}, 'This user needs an account on a different platform to send the songs to.'), save: 'Go to Connections', onSave: async () => { location.hash = '#/connections'; } });

  const hasCover = (p) => p.kind === 'playlist' && Boolean(p.cover_hash || p.cover_url);
  // The tick box for the cover. It can be ticked only where the platform lets the app set one.
  function coverBox(allowed, platform, checked, hint) {
    return checkbox('Copy the cover too', allowed ? hint : `To allow this, sign in to ${platform} again under Connections.`, { id: 'cover', checked: allowed && checked, disabled: !allowed });
  }

  async function openTransfer(playlist, itemIds) {
    const [list, mine] = await Promise.all([targets(playlist), call('GET', `${base()}/playlists`)]);
    if (!list.length) { noTarget(); return; }
    const body = el('div', {});
    const order = el('div', {}, radios('order', 'Order', [['same', 'Same order'], ['inverted', 'Inverted order', 'The last song goes first.']], 'same'));
    const existing = el('p', { hidden: true });
    const coverPlace = el('div', {});
    const fill = () => {
      const platform = names[chosen(body, 'platform')];
      const where = chosen(body, 'destination');
      const options = mine.filter((p) => p.platform === platform && p.kind === 'playlist' && p.id !== playlist.id);
      existing.hidden = where !== 'existing';
      order.hidden = where === 'likes';
      const to = list.find((c) => c.platform_id === chosen(body, 'platform'));
      coverPlace.replaceChildren(hasCover(playlist) && where !== 'likes' ? coverBox(to.can_set_cover, platform, where === 'new', where === 'existing' ? 'It replaces the cover of your playlist.' : null) : '');
      existing.replaceChildren(options.length ? el('label', { cls: 'label', for: 'to' }, 'Which playlist') : `Save your ${platform} playlists in the library first, so you can choose one here.`,
        options.length ? el('select', { id: 'to' }, options.map((p) => el('option', { value: p.id }, p.name))) : '');
    };
    body.append(radios('platform', 'Send to', list.map((c) => [c.platform_id, c.platform, c.display_name]), list[0].platform_id, fill),
      radios('destination', 'Put the songs in', [['new', 'A new playlist'], ['existing', 'A playlist I already have', 'Songs that are already there are left out.'], ['likes', 'My likes']], playlist.kind === 'likes' ? 'likes' : 'new', fill), existing, order, coverPlace);
    fill();
    openDialog({
      title: itemIds ? `Transfer ${plural(itemIds.length, 'song')}` : `Transfer “${playlist.name}”`, body, save: 'Transfer',
      onSave: async () => {
        const destination = chosen(body, 'destination');
        const to = body.querySelector('#to')?.value;
        if (destination === 'existing' && !to) throw new Error('There is no playlist to choose yet.');
        const { id } = await call('POST', `${base()}/transfers`, {
          playlistId: playlist.id, platform: chosen(body, 'platform'), destination, toPlaylistId: to && Number(to), reversed: chosen(body, 'order') === 'inverted', itemIds, copyCover: body.querySelector('#cover')?.checked ?? false,
        });
        location.hash = `#/transfer/${id}`;
      },
    });
  }

  // A new sync for a playlist, or changes to one that exists.
  async function openSync(playlist, sync) {
    const list = sync ? [] : await targets(playlist);
    if (!sync && !list.length) { noTarget(); return; }
    const body = el('div', {});
    const order = el('div', {});
    const coverPlace = el('div', {});
    const current = sync ? (sync.update_mode === 'add_new' ? 'new' : sync.is_reversed ? 'inverted' : 'same') : 'new';
    const fill = () => {
      const likes = sync ? sync.to_kind === 'likes' : chosen(body, 'destination') === 'likes';
      const to = sync ?? list.find((c) => c.platform_id === chosen(body, 'platform'));
      const withCover = !likes && (sync ? sync.from_kind === 'playlist' : hasCover(playlist));
      coverPlace.replaceChildren(withCover ? coverBox(to.can_set_cover, names[sync?.to_platform ?? to.platform_id], sync ? sync.copy_cover : true, 'When the cover changes, the copy gets the new one.') : '');
      order.replaceChildren(radios('order', 'What to update', [['new', 'New songs only', 'Adds songs that are new in the original.'],
        ...(likes ? [] : [['same', 'Same order', 'Checks the order and makes the copy match it.'], ['inverted', 'Inverted order', 'Checks the order and makes the copy the reverse of it.']])], likes ? 'new' : chosen(order, 'order') ?? current));
    };
    if (!sync) {
      body.append(radios('platform', 'Send to', list.map((c) => [c.platform_id, c.platform, c.display_name]), list[0].platform_id, fill),
        radios('destination', 'Put the songs in', [['playlist', 'A new playlist', 'The first sync makes it.'], ['likes', 'My likes']], playlist.kind === 'likes' ? 'likes' : 'playlist', fill));
    }
    body.append(radios('frequency', 'How often', [['daily', 'Daily'], ['weekly', 'Weekly'], ['monthly', 'Monthly']], sync?.frequency ?? 'weekly'), order,
      checkbox('Also remove songs', 'When a song leaves the original, it leaves the copy too. Songs you added to the copy yourself stay.', { id: 'remove', checked: sync?.remove_missing }), coverPlace);
    if (!sync) body.append(el('p', {}, el('label', { cls: 'label', for: 'first' }, 'First sync (empty means now)'), el('input', { type: 'datetime-local', id: 'first' })));
    fill();
    openDialog({
      title: `Sync “${sync?.playlist ?? playlist.name}”`, body, save: sync ? 'Save' : 'Start syncing',
      onSave: async () => {
        const options = { frequency: chosen(body, 'frequency'), order: chosen(body, 'order'), removeMissing: body.querySelector('#remove').checked, copyCover: body.querySelector('#cover')?.checked ?? false };
        if (sync) { await call('PATCH', `${base()}/syncs/${sync.id}`, options); await reload(); return; }
        const first = body.querySelector('#first').value;
        await call('POST', `${base()}/syncs`, {
          ...options, playlistId: playlist.id, platform: chosen(body, 'platform'), destination: chosen(body, 'destination'),
          firstRun: first && new Date(first).toISOString(), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        });
        location.hash = '#/syncs';
      },
    });
  }

  async function openFix(itemId) {
    const item = await call('GET', `${base()}/fixes/${itemId}`);
    const results = el('div', { cls: 'list' });
    const text = el('input', { type: 'text', id: 'search', value: `${item.artist ?? ''} ${item.title ?? ''}`.trim(), onfocus: () => text.select() });
    const finish = async (message) => { document.getElementById('dialog').close(); toast(message); await reload(); };
    const show = (list) => results.replaceChildren(...(list.length ? list.map((s) => el('div', { cls: 'item' }, el('div', { cls: 'grow' }, el('b', {}, s.title),
      el('div', { cls: 'soft small' }, [s.artists, s.album, length(s.duration_ms)].filter(Boolean).join(' · ')), s.platform_url && el('a', { cls: 'small', href: s.platform_url, target: '_blank', rel: 'noreferrer' }, 'Listen')),
    button('Use this', async () => { await call('POST', `${base()}/fixes/${itemId}/choose`, { trackId: s.track_id }); await finish('Your choice is being sent'); }, 'main')))
      : [el('p', { cls: 'soft' }, 'No similar songs yet. Search, or paste a link.')]));
    show(item.suggestions);
    openDialog({
      title: 'Choose the right song', cancel: 'Close', save: 'Find',
      body: [el('p', {}, el('b', {}, item.title ?? 'Unknown song'), el('br'), el('span', { cls: 'soft small' }, [item.artist, length(item.duration_ms)].filter(Boolean).join(' · '))), results,
        el('p', { style: ['margin-top', '18px'] }, el('label', { cls: 'label', for: 'search' }, `Search ${names[item.to_platform_id]}, or paste the song's link`), text),
        button('Leave this song out', async () => { await call('POST', `${base()}/fixes/${itemId}/skip`); await finish('The app will not ask about this song again'); }, 'plain')],
      onSave: async () => {
        show(await call('POST', `${base()}/fixes/${itemId}/search`, { text: text.value }));
        throw new Error(''); // keeps the dialog open
      },
    });
  }

  return { openProfile, openTransfer, openSync, openChooser, openFix };
}
