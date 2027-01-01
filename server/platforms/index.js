import { spotify } from './spotify.js';
import { youtube } from './youtube.js';

// Apple Music is in the database but not here yet, so the app shows it as "later".
export const platforms = { spotify, youtube };
