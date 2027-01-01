import { spotify } from './spotify.js';
import { youtube } from './youtube.js';

// Apple Music is in the database but not here yet, so the app shows it as "later".
export const platforms = { spotify, youtube };

// Spotify asks for an extra permission to set a cover, so accounts connected before need a new sign-in.
export const canSetCover = (platformId, scopes) => {
  const platform = platforms[platformId];
  return Boolean(platform) && (!platform.coverScope || Boolean(scopes?.includes(platform.coverScope)));
};
