import path from 'node:path';
import type { PassageRecord } from '@/types';
import { contentCatalog, contentRoot, readPoetryManifest, verifyPoetryFiles } from './registry';
import { openContentDatabase, type ContentDatabase } from './sqlite';
import type { PoetryManifest, PoetryWork } from './contracts';

const { normalize, compact, pairs, queryTokens, vector, topics, similarCompactOriginal, concreteTask } = require('../../../shared/content/text.cjs') as {
  normalize: (s: string) => string; compact: (s: string) => string; pairs: (s: string) => string[]; queryTokens: (s: string) => string[];
  vector: (s: string) => Float32Array; topics: (s: string) => string[]; similarCompactOriginal: (a: string, b: string) => boolean; concreteTask: (s: string) => boolean;
};
const connections = new Map<string, ContentDatabase>();
const { unpackJSON, decode } = require('../../../shared/content/codec.cjs') as { unpackJSON: (data: Uint8Array) => unknown; decode: (data: Uint8Array) => Uint8Array };
function database(manifest: PoetryManifest, index: number) {
  const shard = manifest.shards[index];
  if (!shard) throw new Error('Unknown shard');
  const file = path.join(contentRoot(), shard.path);
  let db = connections.get(file);
  if (!db) {
    while (connections.size >= 16) { const first = connections.keys().next().value!; connections.get(first)!.close(); connections.delete(first); }
    db = openContentDatabase(file);
    if (db.prepare("SELECT value FROM meta WHERE key='format'").get()?.value !== 'poetry-ngram-v2:64:deflate-1') { db.close(); throw new Error('Content index is incompatible'); }
    connections.set(file, db);
  }
  return db;
}
export function resetContentStore() { for (const db of connections.values()) db.close(); connections.clear(); }
export async function activePoetryManifest() {
  const catalog = await contentCatalog();
  const manifest = await readPoetryManifest(catalog.poetryManifests[0]!);
  await verifyPoetryFiles(manifest);
  // Compatibility belongs to scope resolution, before optional candidates can
  // turn a core request into a runtime failure.
  for (let i=0;i<manifest.shards.length;i++) database(manifest,i);
  return manifest;
}
export async function poetryWork(id: string, revision?: string): Promise<PoetryWork | null> {
  if (!/^[a-f0-9]{32}$/.test(id) || (revision && !/^[a-f0-9]{24}$/.test(revision))) return null;
  const catalog = await contentCatalog();
  for (const file of catalog.poetryManifests) {
    try {
      const manifest = await readPoetryManifest(file);
      await verifyPoetryFiles(manifest);
      const db = database(manifest, parseInt(id[0]!, 16));
      const row = db.prepare('SELECT json FROM works WHERE id=?' + (revision ? ' AND revision=?' : '')).get(...(revision ? [id, revision] : [id]));
      if (row?.json) return unpackJSON(row.json as Uint8Array) as PoetryWork;
    } catch { /* A withdrawn current package must not hide a valid archived revision. */ }
  }
  return null;
}
export async function poetryPassage(id: string, revision?: string): Promise<PassageRecord | undefined> {
  const match = /^poetry-([a-f0-9]{32})-[a-f0-9]+$/.exec(id);
  if (!match) return undefined;
  const work = await poetryWork(match[1]!, revision);
  if (!work || !work.passages.some(p => p.id === id)) return undefined;
  const catalog = await contentCatalog();
  for (const file of catalog.poetryManifests) {
    try {
      const manifest = await readPoetryManifest(file);
      await verifyPoetryFiles(manifest);
      const row = database(manifest, parseInt(work.id[0]!, 16)).prepare('SELECT json FROM passages WHERE id=?').get(id);
      if (row?.json) { const passage = unpackJSON(row.json as Uint8Array) as PassageRecord; if (passage.work?.revision === work.revision) return passage; }
    } catch { /* Continue only through independently verified archives. */ }
  }
  return undefined;
}

export async function activePoetryPassage(id: string, version: string): Promise<PassageRecord | undefined> {
  const match = /^poetry-([a-f0-9]{32})-[a-f0-9]+$/.exec(id);
  if (!match) return undefined;
  const manifest = await activePoetryManifest();
  if (manifest.version !== version) return undefined;
  const row = database(manifest, parseInt(match[1]![0]!, 16)).prepare('SELECT json FROM passages WHERE id=?').get(id);
  return row?.json ? unpackJSON(row.json as Uint8Array) as PassageRecord : undefined;
}

export async function activeAdjacentPoetryPassages(passage: PassageRecord, version: string): Promise<PassageRecord[]> {
  const ref = passage.work;
  if (!ref || !/^[a-f0-9]{32}$/.test(ref.workId)) return [];
  const manifest = await activePoetryManifest();
  if (manifest.version !== version) return [];
  const db = database(manifest, parseInt(ref.workId[0]!, 16));
  const row = db.prepare('SELECT json FROM works WHERE id=? AND revision=?').get(ref.workId, ref.revision);
  if (!row?.json) return [];
  const work = unpackJSON(row.json as Uint8Array) as PoetryWork;
  const index = work.passages.findIndex(item => item.id === passage.id && item.textHash === passage.textHash &&
    item.start === ref.start && item.end === ref.end && work.text.slice(item.start, item.end) === passage.text);
  if (index < 0) return [];

  const neighbors: PassageRecord[] = [];
  for (const range of [work.passages[index + 1], work.passages[index - 1]]) {
    if (!range) continue;
    const next = db.prepare('SELECT json FROM passages WHERE id=?').get(range.id);
    if (!next?.json) continue;
    const candidate = unpackJSON(next.json as Uint8Array) as PassageRecord;
    if (candidate.id === range.id && candidate.corpusVersion === passage.corpusVersion && candidate.textHash === range.textHash &&
        candidate.work?.workId === ref.workId && candidate.work.revision === ref.revision &&
        candidate.work.start === range.start && candidate.work.end === range.end &&
        candidate.text === work.text.slice(range.start, range.end)) neighbors.push(candidate);
  }
  return neighbors;
}
export interface PoetryCandidate { passage: PassageRecord; score: number; matchedTerms: string[] }
type RankedPoetryCandidate = PoetryCandidate & { compactText: string; exactAuthor: boolean; exactTitle: boolean; exactText: boolean };
const ftsTerm = (text: string) => '"' + text.replace(/"/g, '""') + '"';

export async function searchPoetry(query: string, limit = 20, literalTerms: readonly string[] = []): Promise<PoetryCandidate[]> {
  // Seasonal or travel words do not turn a concrete operational question into
  // a poetry request. Explicit requests for poetic expression remain valid.
  if (concreteTask(query)) return [];
  const manifest = await activePoetryManifest();
  const terms = queryTokens(query);
  if (!terms.length) return [];
  const match = terms.map(ftsTerm).join(' OR ');
  const literalKeys = [...new Set(literalTerms.slice(0, 8).map(compact)
    .filter(term => /^\p{Script=Han}{5,20}$/u.test(term)))];
  const legacyPrecise = pairs(query).slice(0, 24).map(ftsTerm).join(' AND ');
  // Index the planned phrases independently of the explanatory focus.
  // The OR of bounded body predicates keeps one precise query per shard.
  const literalPredicates = literalKeys.map(term => '(' + pairs(term).map(ftsTerm).join(' AND ') + ')').join(' OR ');
  const preciseMatch = literalPredicates ? `(${legacyPrecise}) OR body : (${literalPredicates})` : legacyPrecise;
  const qVector = vector(query), intent = topics(query);
  const compactQuery = compact(query);
  const candidates: RankedPoetryCandidate[] = [];
  for (let i = 0; i < manifest.shards.length; i++) {
    const db = database(manifest, i);
    const rows = db.prepare('SELECT p.rowid,p.json,p.vector FROM search JOIN passages p ON p.rowid=search.rowid WHERE search MATCH ? ORDER BY bm25(search,8.0,5.0,1.0,2.0) LIMIT ?').all(match, Math.max(4, Math.min(12, limit)));
    // A long literal quotation must survive broad topic matches before ranking.
    if (preciseMatch) rows.push(...db.prepare('SELECT p.rowid,p.json,p.vector FROM search JOIN passages p ON p.rowid=search.rowid WHERE search MATCH ? ORDER BY bm25(search) LIMIT 3').all(preciseMatch));
    const seenRows = new Set<number>(), seenPassages = new Set<string>();
    for (const row of rows) {
      const rowId = row.rowid as number;
      if (seenRows.has(rowId)) continue;
      seenRows.add(rowId);
      const passage = unpackJSON(row.json as Uint8Array) as PassageRecord;
      if (seenPassages.has(passage.id)) continue;
      seenPassages.add(passage.id);
      const haystack = normalize(passage.source + passage.chapter + passage.text);
      const imagery = passage.imagery || topics(haystack);
      const matchedTerms = terms.filter(t => haystack.includes(t) || imagery.includes(t));
      const coverage = matchedTerms.length / Math.max(1, terms.length);
      const bytes = decode(row.vector as Uint8Array);
      if (!bytes || bytes.byteLength !== 256) throw new Error('Content embedding has invalid dimensions');
      const embedding = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
      let similarity = 0; for (let j = 0; j < 64; j++) similarity += qVector[j]! * embedding[j]!;
      const title = compact(passage.workTitle), compactText = compact(passage.text);
      const exactText = (compactQuery.length >= 4 && compactText.includes(compactQuery)) ||
        literalKeys.some(term => compactText.includes(term));
      const exactTitle = title === compactQuery, exactAuthor = compact(passage.work?.author || '') === compactQuery;
      const exact = compactQuery.includes(title) || exactText;
      const intentMatches = intent.filter(t => imagery.includes(t)).length;
      const sceneScore = intentMatches ? .45 + .25 * intentMatches / intent.length + .10 / Math.sqrt(imagery.length) + .05 * Math.max(0,similarity) + .05 * Math.min(1,120/passage.text.length) : 0;
      const seasonConflict = intent.includes('春景') && !imagery.includes('春景') && imagery.includes('秋意');
      const score = Math.min(.99, Math.max(sceneScore, .20 + coverage * .45 + Math.max(0, similarity) * .15 + (exact ? .25 : 0))) - (seasonConflict && !exact ? .18 : 0);
      candidates.push({ passage, score, matchedTerms, compactText, exactAuthor, exactTitle, exactText });
    }
  }
  const workIds = new Set<string>();
  const acceptedTexts: string[] = [];
  const results: PoetryCandidate[] = [];
  const ranked = candidates.sort((a,b) =>
    Number(b.exactAuthor) - Number(a.exactAuthor) || Number(b.exactTitle) - Number(a.exactTitle) ||
    Number(b.exactText) - Number(a.exactText) || b.score - a.score || a.passage.id.localeCompare(b.passage.id));
  for (const { passage, score, matchedTerms, compactText, exactAuthor, exactTitle, exactText } of ranked) {
    if (workIds.has(passage.workId) || acceptedTexts.some(previous => similarCompactOriginal(previous, compactText))) continue;
    workIds.add(passage.workId);
    acceptedTexts.push(compactText);
    results.push({ passage, score: exactAuthor || exactTitle || exactText ? .999 : score, matchedTerms });
    if (results.length >= Math.min(40, limit)) break;
  }
  return results;
}
