// The colour themes. A theme is seven colours, and the app works out the rest from them, such as the
// colour of a button's text. The server uses this file too, to check a theme before saving it.
export const COLORS = [
  ['accent', 'Main colour', 'Buttons and icons'],
  ['accent2', 'Second colour', 'Blended with the main one'],
  ['bg', 'Background', ''],
  ['side', 'Side menu', ''],
  ['card', 'Cards and windows', ''],
  ['text', 'Text', ''],
  ['soft', 'Softer text', 'Artists and details'],
];

// The original has no colours here: it keeps the ones in app.css, light or dark like the device.
export const PREMADE = [
  { id: 'red', name: 'The Original' },
  { id: 'dawn-dusk', name: 'The Court of Dawn and Dusk', colors: { accent: '#d9d9de', accent2: '#77777f', bg: '#0a0a0b', side: '#141416', card: '#1c1c1f', text: '#ffffff', soft: '#a6a6ad' } },
  { id: 'favorite', name: 'Our Favorite', colors: { accent: '#b8a4f4', accent2: '#9ccbf8', bg: '#ffffff', side: '#f4f1ff', card: '#fcfbff', text: '#2c2748', soft: '#6a658a' } },
  { id: 'favorite-dark', name: 'Our Favorite (Dark)', colors: { accent: '#7a63c9', accent2: '#4273b8', bg: '#13121d', side: '#1b1a29', card: '#232236', text: '#eeecf9', soft: '#a7a3c4' } },
  { id: 'poets', name: 'The Tortured Poets Mode', colors: { accent: '#5b4e42', accent2: '#a89a8a', bg: '#f3efe6', side: '#e7e0d3', card: '#fbf8f1', text: '#29241f', soft: '#6c6257' } },
];
// What the original looks like in seven colours, for its preview and for a copy of it.
export const ORIGINAL = {
  light: { accent: '#d60017', accent2: '#fb5c74', bg: '#ffffff', side: '#f9f9f9', card: '#ffffff', text: '#1d1d1f', soft: '#6b6b70' },
  dark: { accent: '#e0203a', accent2: '#fb5c74', bg: '#1f1f1f', side: '#2a2a2a', card: '#2c2c2e', text: '#f5f5f7', soft: '#a5a5aa' },
};
export const isPremade = (id) => PREMADE.some((t) => t.id === id);

const parts = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const mix = (a, b, share) => {
  const to = parts(b);
  return `#${parts(a).map((v, i) => Math.round(v + (to[i] - v) * share).toString(16).padStart(2, '0')).join('')}`;
};
const light = (hex) => {
  const [r, g, b] = parts(hex).map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export const contrast = (a, b) => (Math.max(light(a), light(b)) + 0.05) / (Math.min(light(a), light(b)) + 0.05);
const worst = (color, others) => Math.min(...others.map((o) => contrast(color, o)));
// Moves a colour towards the text colour until it can be read on all these backgrounds.
const clear = (color, text, on, least) => {
  for (let share = 0; share < 1; share += 0.05) if (worst(mix(color, text, share), on) >= least) return mix(color, text, share);
  return text;
};
const inkOn = (...on) => (worst('#ffffff', on) >= 4.5 || worst('#ffffff', on) >= worst('#16141c', on) ? '#ffffff' : '#16141c');

const surfaces = (c) => [c.bg, c.side, c.card];
export const readable = (c) => worst(c.text, surfaces(c)) >= 4.5;

export function toStyle(c) {
  const on = surfaces(c);
  const dark = light(c.bg) < 0.18;
  return {
    'color-scheme': dark ? 'dark' : 'light',
    '--bg': c.bg, '--side': c.side, '--card': c.card, '--text': c.text,
    '--soft': clear(c.soft, c.text, on, 4.7),
    '--accent': clear(c.accent, c.text, on, 3),
    '--accent-strong': clear(c.accent, c.text, on, 4.7),
    '--accent-soft': `${c.accent}2b`,
    '--button': c.accent, '--on-accent': inkOn(c.accent),
    '--grad': `linear-gradient(135deg, ${c.accent}, ${c.accent2})`, '--on-grad': inkOn(c.accent, c.accent2),
    '--line': `${c.text}1f`, '--hover': `${c.text}0f`,
    '--good': clear(dark ? '#5cd67c' : '#1a7f37', c.text, on, 4.5),
    '--warn': clear(dark ? '#ffb454' : '#9a5b00', c.text, on, 4.5),
    '--bad': clear(dark ? '#ff7a8c' : '#c2182f', c.text, on, 4.5),
    '--shadow': `0 8px 40px ${dark ? '#000000a0' : '#00000026'}`,
  };
}
