import { config } from '../config.js';
import { PlatformError } from '../errors.js';
import { request } from './http.js';

const s = config.spotify;
const uri = (id) => `spotify:track:${id}`;
const chunks = (list, n) => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, i * n + n));
const image = (images) => images?.[0]?.url ?? null;

export const spotify = {
  id: 'spotify',
  name: 'Spotify',
  scopes: ['playlist-read-private', 'playlist-read-collaborative', 'playlist-modify-private',
    'playlist-modify-public', 'user-library-read', 'user-library-modify'],
  coverScope: 'ugc-image-upload',
  isConfigured: () => Boolean(s.clientId),

  signInUrl({ state, challenge, redirectUri }) {
    const url = new URL(`${s.accounts}/authorize`);
    url.search = new URLSearchParams({
      client_id: s.clientId, response_type: 'code', redirect_uri: redirectUri, state,
      scope: [...this.scopes, this.coverScope].join(' '), code_challenge_method: 'S256', code_challenge: challenge,
      show_dialog: 'true', // lets each profile pick its own account
    });
    return url.href;
  },
  exchangeCode: ({ code, verifier, redirectUri }) => request('Spotify', `${s.accounts}/api/token`, {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'authorization_code', code, redirect_uri: redirectUri, client_id: s.clientId, code_verifier: verifier,
    }),
  }),
  refreshToken: (refreshToken) => request('Spotify', `${s.accounts}/api/token`, {
    method: 'POST',
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: s.clientId }),
  }),
  // Spotify sign-ins end six months after the person allowed the app.
  signInEnds(now = new Date()) {
    const end = new Date(now);
    end.setMonth(end.getMonth() + 6);
    return end;
  },
  revoke: async () => {}, // Spotify has no way to do this from an app

  client: (call) => new SpotifyClient(call),
};

function toTrack(t) {
  return {
    // When Spotify swaps in another copy of a song, linked_from holds the one in the playlist.
    id: t.linked_from?.id ?? t.id,
    title: t.name,
    version: null,
    isrc: t.external_ids?.isrc?.toUpperCase() ?? null,
    durationMs: t.duration_ms ?? null,
    explicit: t.explicit ?? null,
    disc: t.disc_number ?? null,
    number: t.track_number ?? null,
    url: t.external_urls?.spotify ?? null,
    artists: (t.artists ?? []).filter((a) => a.id).map(toArtist),
    album: t.album?.id ? {
      id: t.album.id,
      title: t.album.name,
      type: t.album.album_type ?? null,
      upc: t.album.external_ids?.upc ?? null,
      releaseDate: t.album.release_date ?? null,
      totalTracks: t.album.total_tracks ?? null,
      coverUrl: image(t.album.images),
      url: t.album.external_urls?.spotify ?? null,
      artists: (t.album.artists ?? []).filter((a) => a.id).map(toArtist),
    } : null,
  };
}
const toArtist = (a) => ({ id: a.id, name: a.name, url: a.external_urls?.spotify ?? null });

class SpotifyClient {
  batchSize = 100;
  likeBatchSize = 40;

  constructor(call) { this.call = (method, path, options) => call(method, s.api + path, options); }

  async me() {
    this.user ??= await this.call('GET', '/me');
    return { id: this.user.id, name: this.user.display_name || this.user.id, market: this.user.country ?? null };
  }

  async pages(path, limit, onProgress) {
    const all = [];
    for (;;) {
      const page = await this.call('GET', path, { query: { limit, offset: all.length } });
      all.push(...page.items);
      onProgress?.(all.length, page.total);
      if (!page.items.length || all.length >= page.total) return all;
    }
  }

  toPlaylist(p, me) {
    return {
      id: p.id, kind: 'playlist', name: p.name || 'Untitled', description: p.description || null,
      ownerId: p.owner?.id ?? null, ownerName: p.owner?.display_name ?? null,
      visibility: p.public == null ? null : p.public ? 'public' : 'private',
      isCollaborative: p.collaborative ?? null,
      canEdit: p.owner?.id === me.id || Boolean(p.collaborative),
      coverUrl: image(p.images), url: p.external_urls?.spotify ?? null, version: p.snapshot_id ?? null,
      itemCount: (p.items ?? p.tracks)?.total ?? null,
    };
  }

  async likes() {
    const page = await this.call('GET', '/me/tracks', { query: { limit: 1 } });
    return {
      id: 'likes', kind: 'likes', name: 'Liked Songs', canEdit: true, visibility: 'private',
      url: 'https://open.spotify.com/collection/tracks', itemCount: page.total,
    };
  }

  async listPlaylists() {
    const me = await this.me();
    const list = await this.pages('/me/playlists', 50);
    return [await this.likes(), ...list.filter(Boolean).map((p) => this.toPlaylist(p, me))];
  }

  async getPlaylist(id) {
    if (id === 'likes') return this.likes();
    return this.toPlaylist(await this.call('GET', `/playlists/${id}`), await this.me());
  }

  // A deleted Spotify playlist can still be opened by its id, so look for it in the person's list.
  async exists(id) {
    return id === 'likes' || (await this.pages('/me/playlists', 50)).some((p) => p?.id === id);
  }

  async getItems(id, onProgress) {
    const rows = id === 'likes'
      ? await this.pages('/me/tracks', 50, onProgress)
      : await this.pages(`/playlists/${id}/items`, 100, onProgress);
    return rows.map((row) => {
      const t = row.item ?? row.track;
      const common = {
        itemId: null, trackId: t?.linked_from?.id ?? t?.id ?? null, addedAt: row.added_at ?? null, addedBy: row.added_by?.id ?? null,
        shownTitle: t?.name ?? null, shownArtist: t?.artists?.map((a) => a.name).join(', ') || null,
      };
      if (!t) return { ...common, kind: 'unavailable', track: null };
      if (row.is_local || t.is_local) return { ...common, kind: 'local_file', track: null };
      if (t.type === 'episode') return { ...common, kind: 'episode', shownArtist: t.show?.name ?? null, track: null };
      if (!t.id) return { ...common, kind: 'unavailable', track: null };
      return { ...common, kind: 'track', track: toTrack(t) };
    });
  }

  async getTracks(ids) {
    const found = [];
    for (const group of chunks(ids, 50)) {
      const { tracks } = await this.call('GET', '/tracks', { query: { ids: group.join(',') } });
      found.push(...tracks.filter(Boolean).map(toTrack));
    }
    return found;
  }

  async searchText(q) {
    const data = await this.call('GET', '/search', { query: { q: q.slice(0, 250), type: 'track', limit: 10 } });
    return (data.tracks?.items ?? []).filter((t) => t?.id).map(toTrack);
  }

  async findSong({ title, artist, isrc }) {
    if (isrc) {
      const exact = await this.searchText(`isrc:${isrc}`);
      if (exact.length) return exact;
    }
    return this.searchText(`${title} ${artist}`.trim());
  }

  async createPlaylist(name, description) {
    const p = await this.call('POST', '/me/playlists', { body: { name, description, public: false } });
    return this.toPlaylist(p, await this.me());
  }

  setCover(playlistId, jpeg) {
    return this.call('PUT', `/playlists/${playlistId}/images`, { body: jpeg.toString('base64'), type: 'image/jpeg' });
  }

  insert(playlistId, trackIds, index) {
    return this.call('POST', `/playlists/${playlistId}/items`, { body: { uris: trackIds.map(uri), position: index ?? undefined } });
  }

  move(playlistId, item, from, to) {
    return this.call('PUT', `/playlists/${playlistId}/items`, {
      body: { range_start: from, range_length: 1, insert_before: to > from ? to + 1 : to },
    });
  }

  async remove(playlistId, items) {
    const ids = [...new Set(items.map((i) => i.trackId))];
    if (playlistId === 'likes') {
      for (const group of chunks(ids, 40)) {
        await this.call('DELETE', '/me/library', { query: { uris: group.map(uri).join(',') } });
      }
      return;
    }
    for (const group of chunks(ids, 100)) {
      await this.call('DELETE', `/playlists/${playlistId}/items`, { body: { items: group.map((id) => ({ uri: uri(id) })) } });
    }
  }

  like(trackIds) {
    if (trackIds.length > 40) throw new PlatformError('Spotify: too many songs at once', 400);
    return this.call('PUT', '/me/library', { query: { uris: trackIds.map(uri).join(',') } });
  }
}
