import { randomUUID } from 'node:crypto';
import { config } from '../config.js';
import { PlatformError } from '../errors.js';
import { request } from './http.js';

const g = config.youtube;
const MUSIC = '10'; // YouTube's category number for music
const cleanChannel = (name) => (name ?? '').replace(/ - Topic$/, '').replace(/VEVO$/, '');
const best = (t) => (t?.maxres ?? t?.standard ?? t?.high ?? t?.medium ?? t?.default)?.url ?? null;

export function parseLength(iso) {
  const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(iso ?? '');
  if (!m) return null;
  const [d, h, min, sec] = m.slice(1).map((x) => Number(x ?? 0));
  return (((d * 24 + h) * 60 + min) * 60 + sec) * 1000;
}

export const youtube = {
  id: 'youtube',
  name: 'YouTube Music',
  scopes: ['https://www.googleapis.com/auth/youtube'],
  isConfigured: () => Boolean(g.clientId && g.clientSecret),

  signInUrl({ state, challenge, redirectUri }) {
    const url = new URL(g.accounts);
    url.search = new URLSearchParams({
      client_id: g.clientId, response_type: 'code', redirect_uri: redirectUri, state,
      scope: this.scopes.join(' '), code_challenge_method: 'S256', code_challenge: challenge,
      access_type: 'offline', prompt: 'consent select_account',
    });
    return url.href;
  },
  exchangeCode: ({ code, verifier, redirectUri }) => request('Google', g.token, {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'authorization_code', code, redirect_uri: redirectUri, client_id: g.clientId,
      client_secret: g.clientSecret, code_verifier: verifier,
    }),
  }),
  refreshToken: (refreshToken) => request('Google', g.token, {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'refresh_token', refresh_token: refreshToken, client_id: g.clientId, client_secret: g.clientSecret,
    }),
  }),
  // While the Google app is in "Testing", Google ends each sign-in after seven days and says so here.
  signInEnds: (now = new Date(), tokens = {}) => (tokens.refresh_token_expires_in
    ? new Date(now.getTime() + tokens.refresh_token_expires_in * 1000) : null),
  revoke: (token) => request('Google', g.revoke, { method: 'POST', body: new URLSearchParams({ token }) }),

  client: (call) => new YouTubeClient(call),
};

function toTrack(v) {
  const channel = v.snippet.channelTitle ?? '';
  return {
    id: v.id,
    title: v.snippet.title,
    version: null,
    isrc: null,
    durationMs: parseLength(v.contentDetails?.duration),
    explicit: null, disc: null, number: null,
    url: `https://music.youtube.com/watch?v=${v.id}`,
    extra: { topic: channel.endsWith(' - Topic'), cover: best(v.snippet.thumbnails) },
    isMusic: v.snippet.categoryId === MUSIC,
    artists: v.snippet.channelId
      ? [{ id: v.snippet.channelId, name: cleanChannel(channel) || 'Unknown', url: `https://music.youtube.com/channel/${v.snippet.channelId}` }]
      : [],
    album: null,
  };
}

class YouTubeClient {
  batchSize = 1; // YouTube adds songs one at a time
  likeBatchSize = 1;

  constructor(call) {
    this.call = (method, path, options) => call(method, g.api + path, options);
    this.upload = (method, path, options) => call(method, g.upload + path, options);
  }

  async me() {
    if (!this.channel) {
      const data = await this.call('GET', '/channels', { query: { part: 'snippet,contentDetails', mine: true } });
      this.channel = data.items?.[0];
      if (!this.channel) throw new PlatformError('This Google account has no YouTube channel yet. Open YouTube once with it, then try again.', 404);
    }
    return { id: this.channel.id, name: this.channel.snippet.title, market: this.channel.snippet.country ?? null };
  }

  async likesId() {
    await this.me();
    return this.channel.contentDetails?.relatedPlaylists?.likes || 'LL';
  }

  async pages(path, query, onProgress) {
    const all = [];
    let pageToken;
    do {
      const page = await this.call('GET', path, { query: { ...query, maxResults: 50, pageToken } });
      all.push(...(page.items ?? []));
      onProgress?.(all.length, page.pageInfo?.totalResults);
      pageToken = page.nextPageToken;
    } while (pageToken);
    return all;
  }

  toPlaylist(p) {
    return {
      id: p.id, kind: 'playlist', name: p.snippet.title || 'Untitled', description: p.snippet.description || null,
      ownerId: p.snippet.channelId ?? null, ownerName: p.snippet.channelTitle ?? null,
      visibility: p.status?.privacyStatus ?? null, isCollaborative: null,
      canEdit: p.snippet.channelId === this.channel?.id,
      coverUrl: best(p.snippet.thumbnails), url: `https://music.youtube.com/playlist?list=${p.id}`,
      version: p.etag ?? null, itemCount: p.contentDetails?.itemCount ?? null,
    };
  }

  async likes() {
    return {
      id: await this.likesId(), kind: 'likes', name: 'Liked Music', canEdit: true, visibility: 'private',
      url: 'https://music.youtube.com/playlist?list=LM', itemCount: null,
    };
  }

  async listPlaylists() {
    const likes = await this.likes();
    const list = await this.pages('/playlists', { part: 'snippet,contentDetails,status', mine: true });
    return [likes, ...list.map((p) => this.toPlaylist(p))];
  }

  async getPlaylist(id) {
    if (id === await this.likesId()) return this.likes();
    const data = await this.call('GET', '/playlists', { query: { part: 'snippet,contentDetails,status', id } });
    if (!data.items?.length) throw new PlatformError('YouTube Music: this playlist no longer exists', 404);
    return this.toPlaylist(data.items[0]);
  }

  async exists(id) {
    try { await this.getPlaylist(id); return true; } catch (error) {
      if (error.status === 404) return false;
      throw error;
    }
  }

  async getItems(id, onProgress) {
    const isLikes = id === await this.likesId();
    const rows = await this.pages('/playlistItems', { part: 'snippet,contentDetails', playlistId: id }, onProgress);
    const videos = new Map((await this.getTracks(rows.map((r) => r.contentDetails.videoId))).map((t) => [t.id, t]));
    return rows.map((row) => {
      const track = videos.get(row.contentDetails.videoId) ?? null;
      return {
        kind: !track ? 'unavailable' : track.isMusic ? 'track' : 'video',
        itemId: row.id, trackId: row.contentDetails.videoId, addedAt: row.snippet.publishedAt ?? null, addedBy: null,
        shownTitle: track?.title ?? row.snippet.title ?? null,
        shownArtist: track?.artists[0]?.name ?? (cleanChannel(row.snippet.videoOwnerChannelTitle) || null),
        track,
      };
      // YouTube keeps one list for every liked video, so leave out the ones that are not music.
    }).filter((item) => !isLikes || item.kind === 'track');
  }

  async getTracks(ids) {
    const unique = [...new Set(ids)];
    const found = [];
    for (let i = 0; i < unique.length; i += 50) {
      const data = await this.call('GET', '/videos', { query: { part: 'snippet,contentDetails', id: unique.slice(i, i + 50).join(',') } });
      found.push(...(data.items ?? []).map(toTrack));
    }
    return found;
  }

  // Each search uses one of the 100 a day that YouTube allows.
  async searchText(q) {
    const data = await this.call('GET', '/search', {
      query: { part: 'id', q: q.slice(0, 250), type: 'video', videoCategoryId: MUSIC, maxResults: 10 },
    });
    const ids = (data.items ?? []).map((i) => i.id?.videoId).filter(Boolean);
    const byId = new Map((ids.length ? await this.getTracks(ids) : []).map((t) => [t.id, t]));
    return ids.map((id) => byId.get(id)).filter(Boolean);
  }

  findSong({ title, artist }) { return this.searchText(`${artist} ${title}`.trim()); }

  async createPlaylist(name, description) {
    await this.me();
    const p = await this.call('POST', '/playlists', {
      query: { part: 'snippet,status,contentDetails' },
      // YouTube refuses < and > in names.
      body: { snippet: { title: name.replace(/[<>]/g, '').slice(0, 150) || 'Playlist', description }, status: { privacyStatus: 'private' } },
    });
    return this.toPlaylist(p);
  }

  // One request with two parts: which playlist, and the picture.
  async setCover(playlistId, jpeg) {
    const send = (method, info, query) => {
      const line = `cover-${randomUUID()}`;
      const body = Buffer.concat([
        Buffer.from(`--${line}\r\ncontent-type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(info)}\r\n--${line}\r\ncontent-type: image/jpeg\r\n\r\n`),
        jpeg, Buffer.from(`\r\n--${line}--\r\n`)]);
      return this.upload(method, '/playlistImages', { query: { ...query, uploadType: 'multipart' }, body, type: `multipart/related; boundary=${line}` });
    };
    try {
      await send('POST', { snippet: { playlistId, type: 'hero' } }, { part: 'snippet' });
    } catch (error) {
      if (error.reason !== 'imageTypeAlreadyExists' && error.status !== 409) throw error;
      const { items } = await this.call('GET', '/playlistImages', { query: { part: 'snippet', parent: playlistId } });
      const old = items?.find((i) => i.snippet?.type === 'hero') ?? items?.[0];
      if (!old) throw error;
      await send('PUT', { id: old.id });
    }
  }

  async insert(playlistId, [videoId], index) {
    return this.call('POST', '/playlistItems', {
      query: { part: 'snippet' },
      body: { snippet: { playlistId, position: index ?? undefined, resourceId: { kind: 'youtube#video', videoId } } },
    });
  }

  move(playlistId, item, from, to) {
    return this.call('PUT', '/playlistItems', {
      query: { part: 'snippet' },
      body: { id: item.itemId, snippet: { playlistId, position: to, resourceId: { kind: 'youtube#video', videoId: item.trackId } } },
    });
  }

  async remove(playlistId, items) {
    const isLikes = playlistId === await this.likesId();
    for (const item of items) {
      try {
        if (isLikes) await this.rate(item.trackId, 'none');
        else if (item.itemId) await this.call('DELETE', '/playlistItems', { query: { id: item.itemId } });
      } catch (error) {
        if (error.status !== 404) throw error; // already gone
      }
    }
  }

  rate(id, rating) { return this.call('POST', '/videos/rate', { query: { id, rating } }); }
  like([videoId]) { return this.rate(videoId, 'like'); }
}
