import type { ContentDatabase } from './sqlite';

// FTS contains both adjacent pairs and single characters. A modern noun
// often shrinks to one character in a verse. Intersect bounded postings
// before decompressing a passage, even for those short forms.
const maxPostingRows = 32;
const maxExtraRows = 4;
function prepare(db: ContentDatabase) {
  return {
    find: db.prepare('SELECT rowid FROM search WHERE search MATCH ? LIMIT ?'),
    read: db.prepare('SELECT rowid,json,vector FROM passages WHERE rowid=?'),
    // Only dictionary arrays live beyond a request. Never key on query text.
    postings: new WeakMap<string[], number[]>(),
  };
}
const indexes = new WeakMap<ContentDatabase, ReturnType<typeof prepare>>();

function posting(index: ReturnType<typeof prepare>, keys: string[]) {
  const cached = index.postings.get(keys);
  if (cached) return cached;
  // FTS is only a superset. A longer variant that includes another key
  // adds no rows. Check spelling, boundaries and proximity on the text.
  const alternatives = keys.filter(key => /^\p{Script=Han}+$/u.test(key) &&
    !keys.some(other => other && key !== other && key.includes(other)));
  const terms = [...new Set(alternatives.map(key => Array.from(key).slice(0, 2).join('')))];
  if (!terms.length) return [];
  const predicate = 'body : (' + terms.map(key => '"' + key + '"').join(' OR ') + ')';
  const ids = index.find.all(predicate, maxPostingRows + 1).map(row => row.rowid as number);
  index.postings.set(keys, ids);
  return ids;
}

export function poetryEvidence(databases: ContentDatabase[], clues: string[][], total: number) {
  if (clues.length < 2) return;
  const groups = clues.slice(0, 4);
  const frequencies = groups.map(() => 0);
  const shards = databases.map(db => {
    let index = indexes.get(db);
    if (!index) { index = prepare(db); indexes.set(db, index); }
    const masks = new Map<number, number>();
    let saturated = false;
    for (const [i, keys] of groups.entries()) {
      const ids = posting(index, keys);
      if (ids.length > maxPostingRows) { saturated = true; frequencies[i] = total; continue; }
      frequencies[i]! += ids.length;
      for (const id of ids) masks.set(id, (masks.get(id) ?? 0) | (1 << i));
    }
    const rows = [...masks].filter(([, mask]) => mask & (mask - 1));
    return { index, rows, saturated, matches: new Set(rows.map(([id]) => id)) };
  });
  // Saturate at one for images in fewer than 1/128 of passages.
  // Using a conservative upper bound for overflow cannot make an image rarer.
  const weights = frequencies.map(df => Math.max(0, Math.min(1, Math.log2(total / Math.max(df, 1)) / 7)));
  const scores = Array.from({ length: 1 << groups.length }, (_, mask) =>
    weights.reduce((sum, weight, i) => sum + ((1 << i) & mask ? 1 + weight : 0), 0));
  return {
    extra(shard: number, seen: Set<number>) {
      const { index, rows } = shards[shard]!;
      return rows.sort((a, b) => scores[b[1]]! - scores[a[1]]!).filter(([id]) => !seen.has(id))
        .slice(0, maxExtraRows).flatMap(([id]) => {
          const row = index.read.get(id);
          return row ? [row] : [];
        });
    },
    strength(shard: number, id: number, text: string) {
      const { matches, saturated } = shards[shard]!;
      // Overflow limits *additional reads*. An already decoded broad hit
      // may still contain both complete expressions in the same couplet.
      if (!saturated && !matches.has(id)) return 0;
      return nearbyImages(text, groups, weights);
    },
  };
}

interface Hit { start: number; end: number; group: number; full: boolean }

// Find a pair on the punctuated source. Common loose glyphs are not a
// scene. A root must be in the same short phrase, and two roots alone
// require an uncommon image. A third detail can disambiguate a pair but
// cannot rescue evidence from opposite ends of a long poem.
function nearbyImages(text: string, groups: string[][], weights: number[]) {
  const hits: Hit[] = [];
  let mask = 0;
  const seen = new Set<string>();
  for (const [group, keys] of groups.entries()) {
    for (const key of keys) {
      if (!key || seen.has(key)) continue;
      seen.add(key);
      for (let start = text.indexOf(key); start >= 0; start = text.indexOf(key, start + 1)) {
        hits.push({ start, end: start + key.length, group, full: !/^.$/u.test(key) });
        mask |= 1 << group;
      }
    }
  }
  if (!(mask & (mask - 1))) return 0;
  hits.sort((a, b) => a.start - b.start || b.end - a.end);
  let best = 0, from = 0;
  for (const [i, a] of hits.entries()) {
    while (hits[from]!.start < a.start - 32) from++;
    for (let j = i + 1; j < hits.length; j++) {
      const b = hits[j]!;
      if (b.start - a.start >= 64) break;
      if (a.group === b.group || a.end > b.start) continue;
      const span = b.end - a.start;
      if (span > 64) continue;
      const full = Number(a.full) + Number(b.full);
      if (full < 2 && (span > 12 || /[。！？!?]/u.test(text.slice(a.start, b.end)))) continue;
      const left = weights[a.group]!, right = weights[b.group]!;
      let score = 12 + 2 * full + 3 * (left + right) + (span <= 24 ? 2 : span <= 32 ? 1 : 0);
      if (span <= 32 && groups.length > 2) {
        // Give one bonus per independent group within the same window.
        const extra: Hit[] = [];
        let start = a.start, end = b.end;
        for (let k = from; k < hits.length; k++) {
          const c = hits[k]!;
          if (c.start - start >= 32) break;
          if (Math.max(end, c.end) - Math.min(start, c.start) > 32 || c.group === a.group || c.group === b.group ||
              (c.start < a.end && c.end > a.start) || (c.start < b.end && c.end > b.start)) continue;
          if (extra.some(item => item.group === c.group || (item.start < c.end && item.end > c.start))) continue;
          extra.push(c);
          start = Math.min(start, c.start);
          end = Math.max(end, c.end);
          score += (c.full ? 6 : 3) + weights[c.group]!;
        }
      }
      if (!full && Math.max(left, right) < .65 && score < 20) continue;
      best = Math.max(best, score);
    }
  }
  return best;
}
