// The fewest changes that turn the songs now in a playlist into the wanted order.
// "current" is [{itemId, trackId}], "target" is [trackId]. Songs only in "current" are kept at the end.
// Every step counts positions after the steps before it. A move's "to" is the song's final position.
export function planChanges(current, target) {
  const spare = new Map();
  current.forEach((song, index) => {
    if (!spare.has(song.trackId)) spare.set(song.trackId, []);
    spare.get(song.trackId).push(index);
  });
  const wanted = target.map((trackId) => ({ trackId, from: spare.get(trackId)?.shift() ?? null }));
  const used = new Set(wanted.map((w) => w.from));
  current.forEach((song, index) => { if (!used.has(index)) wanted.push({ trackId: song.trackId, from: index }); });

  const staying = longestRising(wanted.map((w) => w.from));
  const list = current.map((song) => song);
  const steps = [];
  let previous = null;
  wanted.forEach((w, n) => {
    let song = w.from == null ? { trackId: w.trackId, itemId: null } : current[w.from];
    if (!staying.has(n)) {
      const from = w.from == null ? -1 : list.indexOf(song);
      if (from >= 0) list.splice(from, 1);
      const to = previous ? list.indexOf(previous) + 1 : 0;
      list.splice(to, 0, song);
      if (from < 0) steps.push({ type: 'insert', trackId: w.trackId, to, wantedIndex: n });
      else if (from !== to) steps.push({ type: 'move', item: song, from, to });
    }
    previous = song;
  });
  return steps;
}

// Which entries can stay where they are: the longest run of rising numbers, skipping nulls.
function longestRising(numbers) {
  const tails = [];
  const before = new Array(numbers.length).fill(-1);
  numbers.forEach((value, i) => {
    if (value == null) return;
    let [low, high] = [0, tails.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (numbers[tails[middle]] < value) low = middle + 1; else high = middle;
    }
    if (low > 0) before[i] = tails[low - 1];
    tails[low] = i;
  });
  const result = new Set();
  for (let i = tails.at(-1) ?? -1; i >= 0; i = before[i]) result.add(i);
  return result;
}
