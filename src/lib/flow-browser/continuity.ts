import type { FlowFrame, FlowSelection } from '../flow/contracts';
import type { FlowSelection as WordChoice } from './controller-host';
import type { BrowserFlowBatch } from './provider';
import type { FlowPathRecord } from './storage';

const { resolveSelection } = require('../../../shared/flow/classic-text') as {
  resolveSelection(frame: FlowFrame, selection: FlowSelection): { id: string; text: string } | null;
};

export type StreamEntry = {
  pathId: string;
  chainId: string;
  kind: 'curated' | 'remote';
  frame: FlowFrame;
};

/** A local reading path, never a synthetic server chain or cursor. */
export async function connectedRecords(
  leaf: FlowPathRecord,
  load: (pathId: string) => Promise<FlowPathRecord | null>,
): Promise<FlowPathRecord[]> {
  const records = [leaf];
  const seen = new Set([leaf.pathId]);
  let child = leaf;
  while (child.parentPathId && !seen.has(child.parentPathId)) {
    const parent = await load(child.parentPathId);
    if (!parent) break;
    seen.add(parent.pathId);
    records.unshift(parent);
    child = parent;
  }
  return records;
}

export function streamEntries(records: FlowPathRecord[], previous: StreamEntry[] = []): StreamEntry[] {
  const entries: StreamEntry[] = [];
  const seen = new Set<string>();
  records.forEach((record, index) => {
    const frames = record.chain.frames as FlowFrame[];
    const next = records[index + 1];
    const boundary = next?.parentEntry?.fromFrameId;
    const stop = boundary ? frames.findIndex(frame => frame.id === boundary) : -1;
    const visible = stop < 0 ? frames : frames.slice(0, stop + 1);
    for (const frame of visible) {
      const key = `${record.pathId}:${frame.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      // The controller deep-copies deliveries. Restore identity for unchanged
      // JSON frames so React can retain the existing glyphs and click handlers.
      const old = previous[entries.length], kind = record.chain.kind === 'curated' ? 'curated' : 'remote';
      const same = old && old.pathId === record.pathId && old.chainId === record.chain.chainId && old.kind === kind &&
        old.frame.id === frame.id && (old.frame === frame || JSON.stringify(old.frame) === JSON.stringify(frame));
      entries.push(same ? old : { pathId: record.pathId, chainId: record.chain.chainId, kind, frame });
    }
  });
  return entries;
}

export function entryKey(entry: StreamEntry) {
  return `${entry.pathId}:${entry.frame.id}`;
}

// A clipped, missing or replaced parent must not turn an unrelated neighbour
// into evidence of a connection. Selection labels come from the stored word.
export function previousReading(entries: StreamEntry[], entry: StreamEntry, records: FlowPathRecord[] = []) {
  const index = entries.findIndex(item => entryKey(item) === entryKey(entry));
  const prior = index > 0 ? entries[index - 1] : undefined;
  if (!entry.frame.ready || !prior?.frame.ready) return;
  if (prior.pathId === entry.pathId) {
    const { continuation, ordinal } = entry.frame;
    if (prior.chainId !== entry.chainId || prior.frame.ordinal + 1 !== ordinal ||
        (continuation && continuation.fromFrameId !== prior.frame.id)) return;
    return { prior };
  }
  const path = records.find(item => item.pathId === entry.pathId);
  const origin = path?.parentEntry;
  if (!origin || origin.thought || path?.parentPathId !== prior.pathId || origin.fromFrameId !== prior.frame.id ||
      entry.chainId !== path.chain.chainId || path.chain.frames[0]?.id !== entry.frame.id) return;
  const selected = origin.selection ? resolveSelection(prior.frame, origin.selection) : null;
  const word = selected && selected.id === origin.anchorId && selected.text === origin.label ? selected.text : undefined;
  const range = origin.selection, { quoteStart, quoteEnd, quote } = prior.frame;
  // Only the reader's verified choice on this excerpt can disambiguate
  // repeated text. Offsets in a gloss or the rest of the book do not apply.
  if (word && range && !range.surface && range.start >= quoteStart && range.end <= quoteEnd &&
      quote.slice(range.start - quoteStart, range.end - quoteStart) === word) {
    return { prior, word, selected: { start: range.start - quoteStart, end: range.end - quoteStart } };
  }
  return { prior, word };
}

// Only reposition inside the current path. An ancestor, a different word,
// a personal reading or an older saved batch still needs the normal branch.
export function loadedContinuation(entries: StreamEntry[], source: StreamEntry, choice: WordChoice, leaf: FlowPathRecord | null) {
  const chain: BrowserFlowBatch | undefined = leaf?.chain;
  const { frame } = source, selection = choice.selection;
  if (!chain?.graph || chain.kind !== 'remote' || chain.seed || chain.chainId !== source.chainId ||
      leaf?.pathId !== source.pathId || choice.pathId !== source.pathId || choice.frameId !== frame.id ||
      chain.contentScope?.packIds.length !== 1 || chain.contentScope.packIds[0] !== 'core' || chain.contentScope.unavailable.length ||
      !frame.ready || frame.provenance !== 'curated' || !selection || selection.surface || selection.surfaceText !== undefined ||
      selection.start < frame.quoteStart || selection.end > frame.quoteEnd) return;
  const index = entries.indexOf(source);
  const next = index < 0 ? undefined : entries[index + 1];
  const link = next?.frame.continuation;
  if (!next || next.pathId !== source.pathId || next.chainId !== source.chainId || !next.frame.ready ||
      next.frame.provenance !== 'curated' || next.frame.corpusVersion !== frame.corpusVersion ||
      next.frame.ordinal !== frame.ordinal + 1 || link?.fromFrameId !== frame.id || !Array.isArray(link.labels)) return;
  const token = resolveSelection(frame, selection);
  return token && token.id === choice.anchorId && token.text === choice.label && link.labels.includes(token.text) ? next : undefined;
}
