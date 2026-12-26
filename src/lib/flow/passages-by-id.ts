import type { PassageRecord } from '@/types';

// Verifying a saved source or a curated branch needs identity, not a full
// lexical search. Share the same lookup when ranking is eventually needed.
const passageMaps = new WeakMap<PassageRecord[], Map<string, PassageRecord>>();
export function passagesById(rows: PassageRecord[]) {
  let map = passageMaps.get(rows);
  if (!map) {
    map = new Map(rows.map(row => [row.id, row]));
    passageMaps.set(rows, map);
  }
  return map;
}
