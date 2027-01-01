import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { config } from './config.js';
import { db } from './db.js';

const SIDE = 640; // pixels
// Spotify takes up to 256 KB after the picture is written as text, which makes it a third longer.
const LARGEST = 190_000;

// Only the platforms' own links are opened: https, or the stand-ins that the tests use.
const allowed = (url) => URL.canParse(url)
  && (url.startsWith('https://') || [config.spotify.api, config.youtube.api].some((api) => new URL(api).origin === new URL(url).origin));

async function download(url) {
  if (!allowed(url)) throw new Error('unexpected link');
  const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(`status ${response.status}`);
  if (Number(response.headers.get('content-length')) > 10_000_000) throw new Error('too large');
  return Buffer.from(await response.arrayBuffer());
}

// Makes a square JPEG that both platforms accept.
export async function toSquare(image) {
  for (const quality of [88, 75, 60, 40]) {
    const jpeg = await sharp(image).rotate().resize(SIDE, SIDE, { fit: 'cover' })
      .flatten({ background: '#ffffff' }).jpeg({ quality }).toBuffer();
    if (jpeg.length <= LARGEST) return jpeg;
  }
  throw new Error('too large');
}

// Saves a playlist's cover next to it. The songs matter more, so a problem here never stops the saving.
export async function saveCover(playlistId, url) {
  try {
    if (!url) { await db.rows('delete_cover', playlistId); return null; }
    const image = await toSquare(await download(url));
    const hash = createHash('sha256').update(image).digest('hex');
    await db.rows('save_cover', playlistId, image, hash);
    return { image, hash };
  } catch (error) {
    console.error(`The cover of playlist ${playlistId} was not saved:`, error.message);
    return null;
  }
}
