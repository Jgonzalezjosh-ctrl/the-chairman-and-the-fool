import { createHash, randomBytes } from 'node:crypto';
import { config } from './config.js';
import { lockTokens, unlockTokens } from './crypto.js';
import { db, transaction } from './db.js';
import { AppError, SignInError } from './errors.js';
import { platforms } from './platforms/index.js';
import { request } from './platforms/http.js';

const pendingSignIns = new Map(); // state -> what we need when the person comes back
const refreshing = new Map(); // connection -> refresh in progress
const redirectUri = (platformId) => `${config.origin}/callback/${platformId}`;

export function getPlatform(id) {
  const platform = platforms[id];
  if (!platform) throw new AppError('This platform is not available yet.', 404);
  if (!platform.isConfigured()) throw new AppError(`The ${platform.name} keys are missing. Run "npm run setup" to add them.`);
  return platform;
}

export function startSignIn(profileId, platformId) {
  const platform = getPlatform(platformId);
  const now = Date.now();
  for (const [key, p] of pendingSignIns) if (now - p.at > 15 * 60_000) pendingSignIns.delete(key);
  const state = randomBytes(24).toString('base64url');
  const verifier = randomBytes(48).toString('base64url');
  pendingSignIns.set(state, { profileId, platformId, verifier, at: now });
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return platform.signInUrl({ state, challenge, redirectUri: redirectUri(platformId) });
}

export async function finishSignIn(platformId, { state, code, error }) {
  const pending = pendingSignIns.get(state);
  pendingSignIns.delete(state);
  if (!pending || pending.platformId !== platformId) throw new AppError('This sign-in took too long. Please connect again.');
  const { profileId, verifier } = pending;
  if (error || !code) return { profileId, cancelled: true };

  const platform = getPlatform(platformId);
  const tokens = await platform.exchangeCode({ code, verifier, redirectUri: redirectUri(platformId) });
  const scopes = tokens.scope?.split(' ') ?? [...platform.scopes, platform.coverScope].filter(Boolean);
  if (platform.scopes.some((scope) => !scopes.includes(scope))) {
    throw new AppError(`${platform.name} did not give the app all the permissions it needs. Please connect again and allow them all.`);
  }
  const api = platform.client((method, url, options) => authorized(platform, method, url, tokens.access_token, options));
  const me = await api.me();
  const connectionId = await transaction(async (tx) => {
    const { id } = await tx.one('save_connection', profileId, platformId, me.id, me.name, me.market, scopes,
      platform.signInEnds(new Date(), tokens));
    await saveTokens(tx, id, tokens, null);
    await tx.rows('resume_paused_transfers', id);
    return id;
  });
  return { profileId, connectionId };
}

async function saveTokens(client, connectionId, tokens, oldRefreshToken) {
  const locked = lockTokens(connectionId, {
    accessToken: tokens.access_token, refreshToken: tokens.refresh_token ?? oldRefreshToken,
  });
  await client.rows('save_tokens', connectionId, locked.access, locked.refresh, locked.dataKey, 1,
    new Date(Date.now() + (tokens.expires_in ?? 3600) * 1000));
}

const authorized = (platform, method, url, token, options) => request(platform.name, url, {
  ...options, method, headers: { authorization: `Bearer ${token}` },
});

async function readTokens(connectionId) {
  const row = await db.one('get_tokens', connectionId);
  if (!row) return null;
  try { return { ...unlockTokens(connectionId, row), endsAt: row.access_expires_at }; } catch { return null; }
}

async function accessToken(connectionId, platform, refusedToken) {
  const tokens = await readTokens(connectionId);
  if (!tokens) return needsSignIn(connectionId, platform);
  const stillGood = tokens.accessToken !== refusedToken && tokens.endsAt > new Date(Date.now() + 60_000);
  if (stillGood) return tokens.accessToken;
  // Spotify may replace the refresh token each time, so only one refresh runs at once.
  if (!refreshing.has(connectionId)) {
    refreshing.set(connectionId, refresh(connectionId, platform, tokens.refreshToken)
      .finally(() => refreshing.delete(connectionId)));
  }
  return refreshing.get(connectionId);
}

async function refresh(connectionId, platform, refreshToken) {
  if (!refreshToken) return needsSignIn(connectionId, platform);
  let fresh;
  try {
    fresh = await platform.refreshToken(refreshToken);
  } catch (error) {
    if (error.reason === 'invalid_grant') return needsSignIn(connectionId, platform);
    throw error;
  }
  await saveTokens(db, connectionId, fresh, refreshToken);
  return fresh.access_token;
}

async function needsSignIn(connectionId, platform) {
  await db.rows('mark_needs_sign_in', connectionId);
  throw new SignInError(platform.name);
}

// The platform's API, signed in as one connected account.
export async function openConnection(connectionId) {
  const connection = await db.one('get_connection', connectionId);
  const platform = connection && getPlatform(connection.platform_id);
  if (!platform || connection.status === 'disconnected') throw new AppError('This account is not connected.');
  let token;
  return platform.client(async (method, url, options) => {
    token = await accessToken(connectionId, platform);
    try {
      return await authorized(platform, method, url, token, options);
    } catch (error) {
      if (error.status !== 401) throw error;
      token = await accessToken(connectionId, platform, token);
      try {
        return await authorized(platform, method, url, token, options);
      } catch (again) {
        if (again.status === 401) return needsSignIn(connectionId, platform);
        throw again;
      }
    }
  });
}

export async function disconnect(profileId, platformId) {
  const row = (await db.rows('list_connections', profileId)).find((c) => c.platform_id === platformId);
  if (!row?.connection_id) throw new AppError('This account is not connected.', 404);
  const id = row.connection_id;
  const tokens = await readTokens(id);
  await transaction(async (tx) => {
    await tx.rows('disconnect_1_pause_syncs', id);
    await tx.rows('disconnect_2_delete_tokens', id);
    await tx.rows('disconnect_3_delete_playlists', id);
    await tx.rows('disconnect_4_mark', id);
  });
  if (tokens) await platforms[platformId]?.revoke(tokens.refreshToken ?? tokens.accessToken).catch(() => {});
}
