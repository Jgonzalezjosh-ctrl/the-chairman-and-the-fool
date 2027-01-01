// Deciding whether a song on one platform is the same song on another.
export const ACCEPT = 0.8;

const NOISE = /\b(official|oficial|music|video|videoclip|audio|lyrics?|lyric|letra|visuali[sz]er|hd|hq|4k|mv|m\/v|explicit|clean|remaster(ed)?|remasterizad[oa]|mono|stereo|version|versi[oó]n|single|album|deluxe|bonus|track|edition|edit|radio|original|mix|from|soundtrack|\d{4})\b/giu;
// A word here on one side only means a different recording.
const VERSIONS = ['live', 'en vivo', 'ao vivo', 'acoustic', 'acustico', 'acustica', 'remix', 'instrumental', 'karaoke',
  'cover', 'tribute', 'sped up', 'slowed', 'nightcore', '8d', 'demo', 'reprise', 'a cappella', 'acapella', 'extended',
  'orchestral', 'unplugged', 'mashup', 'loop', '1 hour'];

const plain = (text) => (text ?? '').toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '')
  .replace(/&/g, ' and ').replace(/['’`]/g, '');
const words = (text) => plain(text).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

const FEAT = /\s*[([]?\b(feat|ft|featuring|with|con)\b\.?\s+([^)\]]*)[)\]]?/iu;

export function cleanTitle(title) {
  let t = plain(title).replace(/[([]\s*(feat|ft|featuring|with|con)\b[^)\]]*[)\]]/giu, ' ')
    .replace(/\s(feat|ft|featuring)\b\.?\s.*$/iu, ' ');
  // Brackets and endings after " - " are dropped only when nothing but noise is inside.
  t = t.replace(/[([]([^)\]]*)[)\]]/gu, (all, inner) => (words(inner.replace(NOISE, ' ')) ? ` ${inner} ` : ' '));
  t = t.replace(/\s[-–—|]\s([^-–—|]*)$/u, (all, ending) => (words(ending.replace(NOISE, ' ')) ? ` ${ending}` : ' '));
  return words(t) || words(title);
}

const versionsIn = (title) => {
  const t = ` ${words(title)} `;
  return VERSIONS.filter((v) => t.includes(` ${v} `));
};

function pairs(text) {
  const t = ` ${text} `;
  const map = new Map();
  for (let i = 0; i < t.length - 1; i++) map.set(t.slice(i, i + 2), (map.get(t.slice(i, i + 2)) ?? 0) + 1);
  return map;
}

// 1 for the same text, 0 for nothing in common.
export function similarity(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const [x, y] = [pairs(a), pairs(b)];
  let shared = 0;
  for (const [p, n] of x) shared += Math.min(n, y.get(p) ?? 0);
  const size = (m) => [...m.values()].reduce((s, n) => s + n, 0);
  return (2 * shared) / (size(x) + size(y));
}

// Videos are often named "Artist - Song", and the channel may not be the artist.
function readings(song) {
  const artists = (song.artists ?? []).map(words).filter(Boolean);
  const feat = FEAT.exec(song.title)?.[2];
  const list = [{ title: cleanTitle(song.title), artists: feat ? [...artists, words(feat)] : artists }];
  const split = song.platform === 'youtube' && !song.topic && /^(.+?)\s+[-–—|]\s+(.+)$/u.exec(song.title);
  if (split) list.push({ title: cleanTitle(split[2]), artists: [words(split[1]), ...artists] });
  return list;
}

function artistScore(a, b) {
  if (!a.length || !b.length) return 0;
  const squash = (s) => s.replace(/ /g, '');
  let best = 0;
  for (const x of a) for (const y of b) {
    const inside = x.length > 2 && y.length > 2 && (` ${x} `.includes(` ${y} `) || ` ${y} `.includes(` ${x} `));
    best = Math.max(best, squash(x) === squash(y) ? 1 : inside ? 0.95 : similarity(x, y));
  }
  return best;
}

// A song here is {platform, title, artists: [names], durationMs, isrc, topic}.
export function scoreMatch(source, candidate) {
  if (source.isrc && source.isrc === candidate.isrc) return 1;
  let text = 0;
  for (const a of readings(source)) for (const b of readings(candidate)) {
    let title = similarity(a.title, b.title);
    // "Driftwood" inside "Driftwood live at the harbour" is close, but never enough on its own.
    if (title < 0.7 && (` ${a.title} `.includes(` ${b.title} `) || ` ${b.title} `.includes(` ${a.title} `))) title = 0.7;
    const artist = artistScore(a.artists, b.artists);
    // Both have to fit: a cover has the right title, and another hit has the right artist.
    const score = 0.6 * title + 0.4 * artist;
    text = Math.max(text, title < 0.4 ? score * 0.4 : title < 0.75 || artist < 0.5 ? score * 0.7 : score);
  }
  let length = 0.7;
  if (source.durationMs && candidate.durationMs) {
    const gap = Math.abs(source.durationMs - candidate.durationMs) / 1000;
    length = gap <= 3 ? 1 : gap >= 40 ? 0 : 1 - (gap - 3) / 37;
  }
  let score = text * (0.8 + 0.2 * length);
  const [v, w] = [versionsIn(source.title), versionsIn(candidate.title)];
  if (v.length !== w.length || v.some((x) => !w.includes(x))) score *= 0.75;
  if (candidate.topic) score += 0.01; // the official song before a video of it
  return Math.round(Math.max(0, Math.min(0.999, score)) * 1000) / 1000;
}

// What to type in the other platform's search.
export function searchTerms(song) {
  const options = readings(song);
  const reading = options.at(-1);
  // Keep version words such as "live", and drop words such as "official video".
  return { title: reading.title, artist: reading.artists[0] ?? '', isrc: song.isrc };
}

export function rankMatches(source, candidates) {
  return candidates.map((track, order) => ({ track, order, score: scoreMatch(source, track) }))
    .sort((a, b) => b.score - a.score || a.order - b.order);
}
