import { FlowError, type FlowFrame, type FlowReadingContext } from './contracts';
import type { FlowSessionStore, StoredChain } from './session-store';

export type RecentReading = { source: string; quote: string; reflection: string };
export const MAX_RECENT_READINGS = 3;

// A model's novelty claim cannot permit a near-copy of an earlier reflection.
// Use substantial trigram coverage, so shared topic words and short phrases
// alone do not reject a genuinely different distinction.
export function repeatsRecentReflection(reflection: string, readings: RecentReading[]): boolean {
  const normalize = (text: string) => text.normalize('NFKC').replace(/[^\p{L}\p{N}]/gu, '');
  const grams = (text: string) => {
    const chars = Array.from(text);
    return new Set(chars.slice(0, -2).map((char, i) => char + chars[i + 1] + chars[i + 2]));
  };
  const line = normalize(reflection);
  if (line.length < 10) return false;
  const current = grams(line);
  return retainRecentReadings(readings).some(reading => {
    const prior = normalize(reading.reflection);
    if (line === prior) return true;
    if (current.size < 24) return false;
    const previous = grams(prior);
    const overlap = Array.from(current).filter(gram => previous.has(gram)).length;
    return overlap >= 24 && overlap / current.size >= 0.5;
  });
}

function bounded(text: string, limit: number) {
  const end = /[\uD800-\uDBFF]/u.test(text[limit - 1] || '') ? limit - 1 : limit;
  return text.slice(0, end);
}

export function retainRecentReadings(readings: RecentReading[]): RecentReading[] {
  const unique = new Map<string, RecentReading>();
  for (const reading of readings) {
    if (!reading.quote || !reading.reflection.trim()) continue;
    const kept = { source: bounded(reading.source, 100), quote: bounded(reading.quote, 80),
      reflection: bounded(reading.reflection, 360) };
    const key = JSON.stringify([kept.source, kept.quote, kept.reflection]);
    unique.delete(key); unique.set(key, kept);
  }
  return Array.from(unique.values()).slice(-MAX_RECENT_READINGS);
}

// Old graph chains could reuse an ordinal when two sentences came from
// the same source. Keep insertion order for ties, and stop at the actual ID.
export function framesThrough(state: StoredChain, through?: Pick<FlowFrame, 'id' | 'ordinal'>) {
  const frames = Object.values(state.nodes).sort((a, b) => a.ordinal - b.ordinal);
  if (!through) return frames;
  const index = frames.findIndex(frame => frame.id === through.id);
  return index < 0 ? frames.filter(frame => frame.ordinal < through.ordinal) : frames.slice(0, index + 1);
}

// A branch from an earlier paragraph must not inherit later, unchosen advice.
// New chains already carry the bounded ancestor summaries. Legacy chains walk
// at most three ancestors through the same owner-bound store.
export async function recentReadingsFor(state: StoredChain, owner: string, store: FlowSessionStore,
  through?: Pick<FlowFrame, 'id' | 'ordinal'>): Promise<RecentReading[]> {
  let current: StoredChain | undefined = state, inherited: RecentReading[] = [];
  let cutoff = through;
  const groups: RecentReading[][] = [], visited = new Set<string>();
  for (let depth = 0; current && depth <= MAX_RECENT_READINGS; depth++) {
    if (visited.has(current.chain.chainId)) break;
    visited.add(current.chain.chainId);
    const frames = framesThrough(current, cutoff).filter(frame => frame.ready);
    groups.unshift(frames.map(frame => ({ source: frame.source, quote: frame.quote, reflection: frame.reflection })));
    if (current.recentReadings !== undefined) { inherited = current.recentReadings; break; }
    if (groups.flat().filter(reading => reading.reflection.trim()).length >= MAX_RECENT_READINGS || !current.chain.parentChainId) break;
    try {
      const fromFrameId = current.chain.entry?.fromFrameId;
      current = await store.getChain(owner, current.chain.parentChainId, fromFrameId);
      cutoff = fromFrameId ? current.nodes[fromFrameId] : undefined;
    }
    catch (error) {
      if (!(error instanceof FlowError) || error.code !== 'CHAIN_EXPIRED') throw error;
      break;
    }
  }
  return retainRecentReadings([...inherited, ...groups.flat()]);
}


// Keep the angle of the first question, not a growing copy of the conversation.
// A change of seed starts its own reading. Automatic continuations never append
// a word the reader did not choose.
export type ReadingTrail = { words: string[]; firstFocus?: string };

export function followWord(parent: StoredChain, word: string): ReadingTrail {
  const firstFocus = parent.trail?.firstFocus ?? (parent.chain.seed && !parent.chain.parentChainId &&
    !parent.readingContext ? bounded(parent.chain.focus, 100) : undefined);
  const prior = parent.trail?.words ?? (parent.readingContext ? [parent.readingContext.word] : []);
  return { words: [...prior, bounded(word, 24)].slice(-6), ...(firstFocus ? { firstFocus } : {}) };
}

export function contextForTurn(state: StoredChain, continuing: boolean, ordinal: number): FlowReadingContext | undefined {
  const context = state.readingContext, trail = state.trail;
  if (!context || !trail) return context;
  // Only a quiet turn between taps can recall the starting question. Keep
  // retrieval focused on the latest choice, and avoid repeating it every turn.
  const count = (state.priorQuotes?.length ?? 0) + ordinal - 1;
  const echo = continuing && count >= 3 && count % 4 === 3 && state.chain.seed && trail.firstFocus;
  if (!echo && trail.words.length < 2) return context;
  return { ...context, trail: { words: trail.words, ...(echo ? { firstFocus: echo } : {}) } };
}
