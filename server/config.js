import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const envFile = fileURLToPath(new URL('../.env', import.meta.url));
if (!process.env.SKIP_ENV_FILE && existsSync(envFile)) process.loadEnvFile(envFile);

const env = process.env;
const port = Number(env.PORT || 8888);

export const config = {
  port,
  origin: `http://127.0.0.1:${port}`,
  databaseUrl: env.DATABASE_URL || '',
  appKey: env.APP_KEY || '',
  spotify: {
    clientId: env.SPOTIFY_CLIENT_ID || '',
    accounts: env.SPOTIFY_ACCOUNTS_URL || 'https://accounts.spotify.com',
    api: env.SPOTIFY_API_URL || 'https://api.spotify.com/v1',
  },
  youtube: {
    clientId: env.GOOGLE_CLIENT_ID || '',
    clientSecret: env.GOOGLE_CLIENT_SECRET || '',
    accounts: env.GOOGLE_AUTH_URL || 'https://accounts.google.com/o/oauth2/v2/auth',
    token: env.GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com/token',
    revoke: env.GOOGLE_REVOKE_URL || 'https://oauth2.googleapis.com/revoke',
    api: env.YOUTUBE_API_URL || 'https://www.googleapis.com/youtube/v3',
  },
};

export function missingSettings() {
  const missing = [];
  if (!config.databaseUrl) missing.push('DATABASE_URL');
  if (!/^[A-Za-z0-9+/]{43}=$/.test(config.appKey)) missing.push('APP_KEY');
  return missing;
}
