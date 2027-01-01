// Stand-ins for Spotify and YouTube, so that tests and demos never touch a real account.
import { createServer } from 'node:http';

export function fakePlatforms(songs) {
  // songs: [{key, title, artist, seconds, isrc, spotify: bool, youtube: false | {title, channel}}]
  const fake = {
    spotify: { playlists: new Map(), likes: [], searches: 0 },
    youtube: { playlists: new Map(), likes: [], searches: 0, searchLimit: 100 },
    refuse: new Set(), images: new Map(), covers: new Map(), noCovers: false, scope: undefined, refreshes: 0, signInEnded: false, calls: [],
  };
  let next = 1;
  const spotifyTrack = (s) => ({
    id: `s-${s.key}`, type: 'track', name: s.title, duration_ms: s.seconds * 1000, explicit: false, disc_number: 1, track_number: 1,
    external_ids: { isrc: s.isrc }, external_urls: { spotify: `https://open.spotify.com/track/s-${s.key}` },
    artists: s.artist.split(', ').map((name) => ({ id: `a-${name}`, name })),
    album: { id: `al-${s.album ?? s.key}`, name: s.album ?? s.title, album_type: 'album', images: s.image ? [{ url: s.image }] : [], artists: [{ id: `a-${s.artist.split(', ')[0]}`, name: s.artist.split(', ')[0] }] },
  });
  const byKey = new Map(songs.map((s) => [s.key, s]));
  const video = (s) => ({
    id: `y-${s.key}`, contentDetails: { duration: `PT${s.seconds}S` },
    snippet: { title: s.youtube.title ?? s.title, channelTitle: s.youtube.channel ?? `${s.artist} - Topic`, channelId: `c-${s.youtube.channel ?? s.artist}`, categoryId: s.youtube.category ?? '10', thumbnails: {} },
  });
  const fits = (q, text) => q.toLowerCase().split(/\s+/).some((w) => w.length > 2 && text.toLowerCase().includes(w));
  fake.add = (platform, id, name, keys) => fake[platform].playlists.set(id, { id, name, items: keys.map((key) => ({ key, item: `i${next++}` })) });
  fake.keys = (platform, id) => fake[platform].playlists.get(id).items.map((i) => i.key).join('');

  const spotifyPlaylist = (p) => ({ id: p.id, name: p.name, owner: { id: 'me', display_name: 'Me' }, public: false, collaborative: false, images: p.image ? [{ url: p.image }] : [], external_urls: { spotify: `https://open.spotify.com/playlist/${p.id}` }, snapshot_id: 'x', items: { total: p.items.length } });
  const youtubePlaylist = (p) => ({ id: p.id, etag: 'x', snippet: { title: p.name, channelId: 'chan', channelTitle: 'Me', thumbnails: {} }, status: { privacyStatus: 'private' }, contentDetails: { itemCount: p.items.length } });
  const fail = (status, reason, message = reason) => Object.assign(new Error(message), { status, reason });

  function spotify(method, path, q, body) {
    const page = (list, map) => { const o = Number(q.offset ?? 0); return { total: list.length, items: list.slice(o, o + Number(q.limit)).map(map) }; };
    const S = fake.spotify;
    if (path === '/me') return { id: 'me', display_name: 'Me' };
    if (path === '/me/tracks') return page(S.likes, (key) => ({ added_at: '2026-01-01T00:00:00Z', track: spotifyTrack(byKey.get(key)) }));
    if (path === '/me/playlists' && method === 'GET') return page([...S.playlists.values()], spotifyPlaylist);
    if (path === '/me/playlists') { const id = `sp${next++}`; fake.add('spotify', id, body.name, []); return spotifyPlaylist(S.playlists.get(id)); }
    const keys = (uris) => uris.map((u) => { const key = u.replace('spotify:track:s-', ''); if (fake.refuse.has(key) || !byKey.has(key)) throw fail(400, undefined, 'Invalid track uri'); return key; });
    if (path === '/me/library') {
      const list = keys(q.uris.split(','));
      S.likes = S.likes.filter((k) => !list.includes(k));
      if (method === 'PUT') S.likes.unshift(...list);
      return null;
    }
    if (path === '/tracks') return { tracks: q.ids.split(',').map((id) => spotifyTrack(byKey.get(id.slice(2)))) };
    if (path === '/search') {
      S.searches++;
      if (Number(q.limit) > 10) throw fail(400, undefined, 'Invalid limit');
      const isrc = /^isrc:(.+)/.exec(q.q)?.[1];
      return { tracks: { items: songs.filter((s) => s.spotify !== false && (isrc ? s.isrc === isrc : fits(q.q, `${s.title} ${s.artist}`))).slice(0, 10).map(spotifyTrack) } };
    }
    const [, pictured] = /^\/playlists\/([^/]+)\/images$/.exec(path) ?? [];
    if (pictured) {
      if (body.length > 256 * 1024 || body.type !== 'image/jpeg') throw fail(400, undefined, 'Bad image');
      fake.covers.set(pictured, Buffer.from(body.toString(), 'base64'));
      return null;
    }
    const [, id, items] = /^\/playlists\/([^/]+)(\/items)?$/.exec(path) ?? [];
    const p = S.playlists.get(id);
    if (!p) throw fail(404, undefined, 'Not found');
    if (!items) return spotifyPlaylist(p);
    if (method === 'GET') return page(p.items, (i) => (i.key === 'LOCAL' ? { is_local: true, item: { name: 'My file', artists: [] } } : { added_at: '2026-01-01T00:00:00Z', item: spotifyTrack(byKey.get(i.key)) }));
    if (method === 'POST') {
      const added = keys(body.uris).map((key) => ({ key, item: null }));
      if (body.position > p.items.length) throw fail(400, undefined, 'Index out of bounds');
      p.items.splice(body.position ?? p.items.length, 0, ...added);
    }
    if (method === 'DELETE') { const gone = keys(body.items.map((i) => i.uri)); p.items = p.items.filter((i) => !gone.includes(i.key)); }
    if (method === 'PUT') { const [moved] = p.items.splice(body.range_start, 1); p.items.splice(body.insert_before > body.range_start ? body.insert_before - 1 : body.insert_before, 0, moved); }
    return { snapshot_id: 'y' };
  }

  function youtube(method, path, q, body) {
    const Y = fake.youtube;
    const page = (list, map) => { const o = Number(q.pageToken ?? 0); const n = Number(q.maxResults); return { items: list.slice(o, o + n).map(map), pageInfo: { totalResults: list.length }, nextPageToken: o + n < list.length ? String(o + n) : undefined }; };
    const keyOf = (id) => { const key = id.slice(2); if (fake.refuse.has(key)) throw fail(404, 'videoNotFound'); return key; };
    if (path === '/channels') return { items: [{ id: 'chan', snippet: { title: 'Me' }, contentDetails: { relatedPlaylists: { likes: 'LL' } } }] };
    if (path === '/playlists' && method === 'GET') return q.id ? { items: Y.playlists.has(q.id) ? [youtubePlaylist(Y.playlists.get(q.id))] : [] } : page([...Y.playlists.values()], youtubePlaylist);
    if (path === '/playlists') { const id = `PL${next++}`; fake.add('youtube', id, body.snippet.title, []); return youtubePlaylist(Y.playlists.get(id)); }
    if (path === '/videos/rate') { const key = keyOf(q.id); Y.likes = Y.likes.filter((k) => k !== key); if (q.rating === 'like') Y.likes.unshift(key); return null; }
    if (path === '/videos') return { items: q.id.split(',').map((id) => byKey.get(id.slice(2))).filter((s) => s?.youtube && !s.gone).map(video) };
    if (path === '/search') {
      if (Y.searches >= Y.searchLimit) throw fail(403, 'quotaExceeded', 'The request cannot be completed because you have exceeded your quota.');
      Y.searches++;
      return { items: songs.filter((s) => s.youtube && fits(q.q, `${s.youtube.title ?? s.title} ${s.artist}`)).slice(0, 10).map((s) => ({ id: { videoId: `y-${s.key}` } })) };
    }
    if (path === '/playlistImages') {
      if (method === 'GET') return { items: fake.covers.has(q.parent) ? [{ id: `hero-${q.parent}`, snippet: { playlistId: q.parent, type: 'hero' } }] : [] };
      if (fake.noCovers) throw fail(403, 'forbidden', 'Not eligible');
      const start = body.indexOf('\r\n\r\n') + 4;
      const info = JSON.parse(body.subarray(start, body.indexOf('\r\n--', start)).toString());
      const picture = body.subarray(body.indexOf('\r\n\r\n', start) + 4, body.lastIndexOf('\r\n--'));
      const to = method === 'PUT' ? info.id.slice(5) : info.snippet.playlistId;
      if (method === 'POST' && fake.covers.has(to)) throw fail(409, 'imageTypeAlreadyExists');
      fake.covers.set(to, Buffer.from(picture));
      return {};
    }
    if (path === '/playlistItems' && method === 'GET') {
      const list = q.playlistId === 'LL' ? Y.likes.map((key) => ({ key, item: `l${key}` })) : Y.playlists.get(q.playlistId)?.items;
      if (!list) throw fail(404, 'playlistNotFound');
      return page(list, (i) => ({ id: i.item, contentDetails: { videoId: `y-${i.key}` }, snippet: { title: 'Deleted video', publishedAt: '2026-01-01T00:00:00Z' } }));
    }
    if (method === 'DELETE') { for (const p of Y.playlists.values()) p.items = p.items.filter((i) => i.item !== q.id); return null; }
    const s = body.snippet;
    const p = Y.playlists.get(s.playlistId);
    const key = keyOf(s.resourceId.videoId);
    if (s.position > p.items.length) throw fail(400, 'invalidPlaylistItemPosition');
    if (method === 'PUT') p.items.splice(s.position, 0, p.items.splice(p.items.findIndex((i) => i.item === body.id), 1)[0]);
    else p.items.splice(s.position ?? p.items.length, 0, { key, item: `i${next++}` });
    return {};
  }

  const server = createServer(async (req, res) => {
    const parts = [];
    for await (const part of req) parts.push(part);
    const raw = Object.assign(Buffer.concat(parts), { type: req.headers['content-type'] });
    const text = raw.toString();
    const url = new URL(req.url, 'http://x');
    const q = Object.fromEntries(url.searchParams);
    const send = (status, data) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(data == null ? '' : JSON.stringify(data)); };
    const [, platform, rest] = /^\/(spotify|youtube)(\/.*)$/.exec(url.pathname) ?? [];
    if (url.pathname.startsWith('/image/')) { const image = fake.images.get(url.pathname.slice(7)); res.writeHead(image ? 200 : 404); return res.end(image); }
    if (rest === '/authorize' || rest === '/auth') { res.writeHead(302, { location: `${q.redirect_uri}?code=x&state=${q.state}` }); return res.end(); }
    if (rest === '/token' || rest === '/api/token') {
      const form = new URLSearchParams(text);
      if (form.get('grant_type') === 'refresh_token') {
        fake.refreshes++;
        if (fake.signInEnded) return send(400, { error: 'invalid_grant', error_description: 'Refresh token expired' });
      }
      return send(200, { access_token: `token-${platform}-${next++}`, refresh_token: 'refresh', expires_in: 3600, scope: platform === 'spotify' ? fake.scope : undefined, ...(platform === 'youtube' ? { refresh_token_expires_in: 604800 } : {}) });
    }
    if (rest === '/revoke') return send(200, {});
    if (!req.headers.authorization?.startsWith(`Bearer token-${platform}-`) || fake.expired === req.headers.authorization) return send(401, { error: { message: 'Bad token' } });
    fake.lastToken = req.headers.authorization;
    fake.calls.push(`${platform} ${req.method} ${rest}`);
    try { return send(200, (platform === 'spotify' ? spotify : youtube)(req.method, rest, q, !text ? null : /json/.test(raw.type) ? JSON.parse(text) : raw)); } catch (error) {
      if (!error.status) console.error(error);
      return send(error.status ?? 500, { error: { message: error.message, errors: error.reason && [{ reason: error.reason }] } });
    }
  });
  fake.start = () => new Promise((resolve) => { server.listen(0, '127.0.0.1', () => { fake.url = `http://127.0.0.1:${server.address().port}`; resolve(fake); }); });
  fake.stop = () => { server.closeAllConnections(); server.close(); };
  fake.env = () => ({
    SPOTIFY_ACCOUNTS_URL: `${fake.url}/spotify`, SPOTIFY_API_URL: `${fake.url}/spotify`, SPOTIFY_CLIENT_ID: 'id',
    GOOGLE_AUTH_URL: `${fake.url}/youtube/auth`, GOOGLE_TOKEN_URL: `${fake.url}/youtube/token`, GOOGLE_REVOKE_URL: `${fake.url}/youtube/revoke`,
    YOUTUBE_UPLOAD_URL: `${fake.url}/youtube`, YOUTUBE_API_URL: `${fake.url}/youtube`, GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret',
  });
  return fake;
}
