import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { config } from './config.js';

// Each sign-in gets its own random key, and APP_KEY locks that key.
// Layout of a locked value: 12 bytes nonce, 16 bytes tag, then the data.
function lock(key, data, label) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(Buffer.from(label));
  const body = Buffer.concat([cipher.update(data), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), body]);
}

function unlock(key, locked, label) {
  const decipher = createDecipheriv('aes-256-gcm', key, locked.subarray(0, 12));
  decipher.setAAD(Buffer.from(label));
  decipher.setAuthTag(locked.subarray(12, 28));
  return Buffer.concat([decipher.update(locked.subarray(28)), decipher.final()]);
}

const appKey = () => Buffer.from(config.appKey, 'base64');

export function lockTokens(connectionId, { accessToken, refreshToken }) {
  const dataKey = randomBytes(32);
  return {
    access: lock(dataKey, accessToken, `access:${connectionId}`),
    refresh: refreshToken ? lock(dataKey, refreshToken, `refresh:${connectionId}`) : null,
    dataKey: lock(appKey(), dataKey, `key:${connectionId}`),
  };
}

export function unlockTokens(connectionId, row) {
  const dataKey = unlock(appKey(), row.data_key_enc, `key:${connectionId}`);
  return {
    accessToken: unlock(dataKey, row.access_token_enc, `access:${connectionId}`).toString(),
    refreshToken: row.refresh_token_enc
      ? unlock(dataKey, row.refresh_token_enc, `refresh:${connectionId}`).toString()
      : null,
  };
}
