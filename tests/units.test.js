import { contrast, PREMADE, readable, toStyle } from '../public/js/themes.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toCsv, toExcel } from '../server/export.js';
import { songIdFromLink } from '../server/links.js';
import { ACCEPT, cleanTitle, rankMatches, scoreMatch, searchTerms } from '../server/matching.js';
import { planChanges } from '../server/ordering.js';
import { nextPacificMidnight } from '../server/platforms/http.js';
import { parseLength } from '../server/platforms/youtube.js';

const song = (title, artist, seconds, extra = {}) => ({ platform: 'spotify', title, artists: [artist], durationMs: seconds * 1000, ...extra });
const video = (title, channel, seconds, extra = {}) => song(title, channel, seconds, { platform: 'youtube', ...extra });
const accepts = (a, b) => scoreMatch(a, b) >= ACCEPT;

test('the same song is accepted under the names platforms give it', () => {
  const s = song('Paper Lanterns (feat. Mara Vela) - 2011 Remaster', 'The Night Owls', 215);
  assert.ok(accepts(s, video('Paper Lanterns', 'The Night Owls', 216, { topic: true })));
  assert.ok(accepts(s, video('The Night Owls - Paper Lanterns (Official Video)', 'NightOwls', 222)));
  assert.ok(accepts(s, video('The Night Owls - Paper Lanterns ft. Mara Vela [Lyrics]', 'Some Lyrics Channel', 214)));
  assert.ok(accepts(song('Canción del Mar', 'Lucía Peña', 180), video('Cancion del mar', 'Lucia Pena', 181, { topic: true })));
  assert.ok(accepts(song('夜に駆ける', 'ヨル', 200), video('夜に駆ける', 'ヨル', 200, { topic: true })));
});

test('a different recording or song is not accepted', () => {
  const s = song('Paper Lanterns', 'The Night Owls', 215);
  assert.ok(!accepts(s, video('Paper Lanterns (Live at the Harbour)', 'The Night Owls', 250)));
  assert.ok(!accepts(s, video('Paper Lanterns (Karaoke)', 'The Night Owls', 215)));
  assert.ok(!accepts(s, video('Paper Lanterns', 'Other People', 215, { topic: true })));
  assert.ok(!accepts(s, video('Glass River', 'The Night Owls', 215, { topic: true })));
  assert.ok(!accepts(song('Hello', 'The Night Owls', 200), song('Hello Goodbye', 'The Night Owls', 200)));
  assert.ok(!accepts(song('1999', 'The Night Owls', 200), song('2002', 'The Night Owls', 200)));
});

test('matching: ISRC wins, titles keep their meaning, and the best comes first', () => {
  assert.equal(scoreMatch(song('A', 'B', 1, { isrc: 'X1' }), song('C', 'D', 9, { isrc: 'X1' })), 1);
  assert.equal(cleanTitle('1999'), '1999');
  assert.equal(cleanTitle('Radio (Official Video)'), 'radio');
  assert.deepEqual(searchTerms(video('The Night Owls - Paper Lanterns (Official Video)', 'Channel', 1)), { title: 'paper lanterns', artist: 'the night owls', isrc: undefined });
  const ranked = rankMatches(song('Paper Lanterns', 'The Night Owls', 215), [video('Paper Lanterns (Live)', 'The Night Owls', 215), video('Paper Lanterns', 'The Night Owls', 215, { topic: true })]);
  assert.equal(ranked[0].order, 1);
});

// Carries out the steps the way the platforms do, and compares the result.
function apply(current, target) {
  const steps = planChanges(current.map((trackId, i) => ({ trackId, itemId: i })), target);
  const list = [...current];
  for (const s of steps) {
    if (s.type === 'move') {
      assert.equal(list[s.from], s.item.trackId);
      list.splice(s.to, 0, list.splice(s.from, 1)[0]);
    } else list.splice(s.to, 0, s.trackId);
  }
  return { list, steps };
}

test('ordering reaches the wanted order with few steps', () => {
  assert.equal(apply([..."abcd"], [..."abcd"]).steps.length, 0);
  assert.deepEqual(apply([..."abcd"], [..."bcd"]), { list: [..."bcda"], steps: [{ type: 'move', item: { trackId: 'a', itemId: 0 }, from: 0, to: 3 }] });
  assert.equal(apply([..."abcd"], [..."xabcd"]).steps.length, 1);
  let seed = 7;
  const random = (n) => { seed = (seed * 48271) % 2147483647; return seed % n; };
  for (let round = 0; round < 500; round++) {
    const make = () => Array.from({ length: random(9) }, () => 'abcdef'[random(6)]);
    const [current, target] = [make(), make()];
    const { list } = apply(current, target);
    assert.deepEqual(list.slice(0, target.length), target);
    const rest = [...current];
    for (const t of target) if (rest.includes(t)) rest.splice(rest.indexOf(t), 1);
    assert.deepEqual(list.slice(target.length).sort(), rest.sort());
  }
});

test('YouTube limits start again at midnight in California', () => {
  assert.equal(nextPacificMidnight(new Date('2027-01-01T20:00:00Z')).toISOString(), '2027-01-02T08:01:00.000Z');
  assert.equal(nextPacificMidnight(new Date('2027-07-01T20:00:00Z')).toISOString(), '2027-07-02T07:01:00.000Z');
});

test('lengths', () => {
  assert.equal(parseLength('PT3M35S'), 215000);
  assert.equal(parseLength('PT1H2S'), 3602000);
  assert.equal(parseLength(undefined), null);
});

test('downloads', async () => {
  const rows = [{ Number: 1, Title: '=1+1, "x"', Artists: 'Lucía', Album: null, Length: '3:00', ISRC: null, Added: new Date('2026-05-01T10:00:00Z'), Platform: 'Spotify', Link: 'https://x' }];
  assert.equal(toCsv(rows), '\uFEFFNumber,Title,Artists,Album,Length,ISRC,Added,Platform,Link\r\n1,"\'=1+1, ""x""",Lucía,,3:00,,2026-05-01,Spotify,https://x\r\n');
  assert.equal((await toExcel(rows)).subarray(0, 2).toString(), 'PK');
});

test('song links', () => {
  for (const link of ['https://open.spotify.com/track/4uLU6hMC?si=abc', 'open.spotify.com/intl-es/track/4uLU6hMC', 'spotify:track:4uLU6hMC']) {
    assert.equal(songIdFromLink(link, 'spotify'), '4uLU6hMC', link);
  }
  for (const link of ['https://music.youtube.com/watch?v=a_b-C12&list=RD', 'https://www.youtube.com/watch?v=a_b-C12', 'https://youtu.be/a_b-C12?t=3', 'm.youtube.com/shorts/a_b-C12']) {
    assert.equal(songIdFromLink(link, 'youtube'), 'a_b-C12', link);
  }
  assert.equal(songIdFromLink('The Night Owls: Amber Skies', 'youtube'), null);
  assert.throws(() => songIdFromLink('https://open.spotify.com/track/x', 'youtube'), /This is a Spotify link/);
  assert.throws(() => songIdFromLink('https://open.spotify.com/playlist/x', 'spotify'), /not for one song/);
  assert.throws(() => songIdFromLink('https://music.youtube.com/playlist?list=PL1', 'youtube'), /not for one song/);
  assert.throws(() => songIdFromLink('https://example.com/a', 'youtube'), /Paste a YouTube Music link/);
});

test('every premade theme can be read', () => {
  for (const { id, colors } of PREMADE.filter((t) => t.colors)) {
    assert.ok(readable(colors), id);
    const s = toStyle(colors);
    for (const on of ['--bg', '--side', '--card']) for (const text of ['--text', '--soft', '--accent-strong', '--good', '--warn', '--bad']) assert.ok(contrast(s[text], s[on]) >= 4.5, `${id} ${text} on ${on}`);
    assert.ok(contrast(s['--on-accent'], s['--button']) >= 4.5, `${id} button`);
  }
});
