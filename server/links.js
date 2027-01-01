import { AppError } from './errors.js';

// Reads a song's id from a pasted link. Returns null when the text is not a link, so that it is
// searched for instead. Links of another platform or to a whole playlist get a clear answer.
const NAMES = { spotify: 'Spotify', youtube: 'YouTube Music', apple_music: 'Apple Music' };
const wrong = (message) => { throw new AppError(message); };

export function songIdFromLink(text, platformId) {
  const uri = /^spotify:(\w+):([A-Za-z0-9]+)$/.exec(text);
  const site = /^(https?:\/\/|(www\.|m\.|music\.|open\.)?(youtube\.com|youtu\.be|spotify\.com|spotify\.link|music\.apple\.com)\/)\S+$/i;
  if (!uri && !site.test(text)) return null;

  let from = 'spotify';
  let id = uri?.[1] === 'track' ? uri[2] : null;
  if (!uri) {
    let url;
    try { url = new URL(/^https?:/i.test(text) ? text : `https://${text}`); } catch { wrong('This link does not work. Copy it again.'); }
    const host = url.hostname.replace(/^(www|m)\./, '');
    const parts = url.pathname.split('/').filter(Boolean);
    if (host === 'open.spotify.com') {
      if (parts[0]?.startsWith('intl-')) parts.shift();
      if (parts[0] === 'track') id = parts[1];
    } else if (host === 'spotify.link') {
      wrong('This is a short Spotify link. Open it, and then copy the address that starts with open.spotify.com.');
    } else if (host === 'youtube.com' || host === 'music.youtube.com') {
      from = 'youtube';
      id = parts[0] === 'watch' ? url.searchParams.get('v') : ['shorts', 'live', 'embed'].includes(parts[0]) ? parts[1] : null;
    } else if (host === 'youtu.be') {
      from = 'youtube';
      id = parts[0];
    } else if (host === 'music.apple.com') {
      from = 'apple_music';
    } else wrong(`Paste a ${NAMES[platformId]} link.`);
  }
  if (from !== platformId) wrong(`This is a ${NAMES[from]} link. The song goes to ${NAMES[platformId]}, so paste its ${NAMES[platformId]} link.`);
  if (!/^[\w-]{1,64}$/.test(id ?? '')) wrong('This link is not for one song. Open the song, press Share and copy its link.');
  return id;
}
