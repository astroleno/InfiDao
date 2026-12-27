import { FlowError, type FlowChain, type FlowFrame, type FlowReadingContext } from './contracts';
import { retainSemantics, type SemanticEntry } from './semantic-index';
import type { RecentReading, ReadingTrail } from './reading-history';
import type { VerifiedBranch, VerifiedBranchDraft } from './verified-branch';
import type { WorkReference } from '@/lib/content/contracts';

export const SESSION_TTL_MS = 6 * 60 * 60 * 1000;
export const OPERATION_LEASE_MS = 45_000;
const VERIFIED_BRANCH_LIMIT = 24;
export const FRAME_WINDOW = 64;
export type PoetrySelection = Pick<FlowFrame, 'sourceId' | 'corpusVersion' | 'textHash' | 'quoteStart' | 'quoteEnd'> & {
  work: WorkReference;
  word: { start: number; end: number; label: string };
};
export type StoredChain = {
  owner: string; chain: FlowChain; terms: string[]; seen: string[];
  nodes: Record<string, FlowFrame>; branches: Record<string, string>;
  initial?: FlowChain; fromQuote?: string; priorQuotes?: string[]; generationKey: string; updated: number;
  priorQuotesComplete?: boolean;
  readingContext?: FlowReadingContext;
  poetrySelection?: PoetrySelection;
  recentReadings?: RecentReading[];
  trail?: ReadingTrail;
  pendingVerifiedBranch?: VerifiedBranchDraft;
};
export type OperationLease = { key: string; holder: string; version: number; expiresAt: number };
type Reservation = { semantics: SemanticEntry[]; declined?: string[]; verifiedBranches?: VerifiedBranch[] } & (
  | { result: FlowChain; lease: null; chain: null }
  | { result: null; lease: OperationLease; chain: StoredChain | null }
);
type Operation = { declined?: string[]; version: number; holder: string; expiresAt: number; updated: number; chainId?: string; result?: FlowChain };
type SessionDocument = {
  schemaVersion: 1; revision: number; chains: Record<string, StoredChain>; operations: Record<string, Operation>;
  requests: Record<string, { fingerprint: string; key: string; updated: number }>;
  semantics?: SemanticEntry[];
  verifiedBranches?: VerifiedBranch[];
};
export type AtomicDocumentBackend = {
  read: (key: string) => Promise<{ value: string | null; now: number }>;
  compareSwap: (key: string, expected: string | null, value: string, ttlMs: number, lease?: OperationLease) => Promise<'ok' | 'conflict' | 'lost'>;
};
const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
const fresh = (): SessionDocument => ({ schemaVersion: 1, revision: 0, chains: {}, operations: {}, requests: {} });
const lost = () => new FlowError('OPERATION_EXPIRED', '这次展开已经停止，请重新尝试。', 409);
const expired = () => new FlowError('CHAIN_EXPIRED', '当前经文暂时无法在线接续，原文仍可阅读。', 410);
const ownsLease = (document: SessionDocument, lease: OperationLease, now: number) => {
  const operation = document.operations[lease.key];
  return operation?.holder === lease.holder && operation.version === lease.version && operation.expiresAt > now;
};

export class MemoryDocumentBackend implements AtomicDocumentBackend {
  private documents = new Map<string, { value: string; expiresAt: number }>();
  constructor(private now: () => number = Date.now, private limit = 128) {}
  async read(key: string) {
    const now = this.now();
    const document = this.documents.get(key);
    if (document && document.expiresAt <= now) this.documents.delete(key);
    return { value: this.documents.get(key)?.value ?? null, now };
  }
  async compareSwap(key: string, expected: string | null, value: string, ttlMs: number, lease?: OperationLease): Promise<'ok' | 'conflict' | 'lost'> {
    // No await between reading and writing: this is the memory implementation's atomic boundary.
    const now = this.now(), saved = this.documents.get(key);
    const current = saved && saved.expiresAt > now ? saved.value : null;
    if (lease && (!current || !ownsLease(JSON.parse(current), lease, now))) return 'lost';
    if (current !== expected) return 'conflict';
    if (!current && this.documents.size >= this.limit) {
      for (const [id, document] of this.documents) if (document.expiresAt <= now) this.documents.delete(id);
      if (this.documents.size >= this.limit) throw new FlowError('STORE_FULL', '阅读服务暂时繁忙，请稍后再试。', 503);
    }
    this.documents.set(key, { value, expiresAt: now + ttlMs });
    return 'ok';
  }
  clear() { this.documents.clear(); }
}

type ParentEdge = { id: string; edge: string };

function connectParent(document: SessionDocument, owner: string, parent: ParentEdge, chainId: string, now: number) {
  const ancestor = document.chains[parent.id];
  if (!ancestor || ancestor.owner !== owner) throw expired();
  const mapped = ancestor.branches[parent.edge];
  if (mapped && mapped !== chainId) throw new FlowError('BRANCH_CHANGED', '这处联系已经展开，请返回后重试。', 409);
  ancestor.branches[parent.edge] = chainId;
  ancestor.updated = now;
}

export function createSessionStore(backend: AtomicDocumentBackend, options: { createId: () => string; prefix?: string; leaseMs?: number } ) {
  const prefix = options.prefix || 'flow:session:';
  const leaseMs = options.leaseMs || OPERATION_LEASE_MS;
  function prune(document: SessionDocument, now: number) {
    document.semantics = retainSemantics(document.semantics || [], [], now);
    if (document.verifiedBranches) document.verifiedBranches = document.verifiedBranches.filter(entry => entry.updated + SESSION_TTL_MS > now);
    for (const [key, chain] of Object.entries(document.chains)) if (chain.updated + SESSION_TTL_MS <= now) delete document.chains[key];
    for (const [key, operation] of Object.entries(document.operations)) if (operation.updated + SESSION_TTL_MS <= now) delete document.operations[key];
    for (const [key, request] of Object.entries(document.requests)) if (request.updated + SESSION_TTL_MS <= now) delete document.requests[key];
  }
  async function mutate<T>(owner: string, change: (document: SessionDocument, now: number) => T, lease?: OperationLease, signal?: AbortSignal): Promise<T> {
    const key = prefix + owner;
    for (let attempt = 0; attempt < 20; attempt++) {
      signal?.throwIfAborted();
      const saved = await backend.read(key), document: SessionDocument = saved.value ? JSON.parse(saved.value) : fresh();
      if (document.schemaVersion !== 1) throw new FlowError('SESSION_VERSION', '这次在线阅读的格式已经变化，已保存的经文仍可阅读。', 409);
      prune(document, saved.now);
      if (lease && !ownsLease(document, lease, saved.now)) throw lost();
      const result = change(document, saved.now);
      document.revision++;
      if (Object.keys(document.chains).length > 128 || Object.keys(document.operations).length > 2048 || Object.keys(document.requests).length > 4096) {
        throw new FlowError('SESSION_FULL', '这次阅读的在线记录已满，已保存的经文仍可阅读。', 429);
      }
      const value = JSON.stringify(document);
      if (value.length > 4 * 1024 * 1024) throw new FlowError('SESSION_FULL', '这次阅读的在线记录已满，已保存的经文仍可阅读。', 429);
      signal?.throwIfAborted();
      const committed = await backend.compareSwap(key, saved.value, value, SESSION_TTL_MS, lease);
      if (committed === 'lost') throw lost();
      if (committed === 'ok') return result;
    }
    throw new FlowError('CHAIN_BUSY', '这条联系正在展开，请稍后再试。', 409);
  }
  async function readChain(owner: string, id: string | undefined, lookup?: 'next' | { through: string }) {
    if (!id) throw expired();
    const { value, now } = await backend.read(prefix + owner);
    const document: SessionDocument | null = value ? JSON.parse(value) : null;
    if (document && document.schemaVersion !== 1) throw new FlowError('SESSION_VERSION', '这次在线阅读的格式已经变化，已保存的经文仍可阅读。', 409);
    const chain = document?.chains[id];
    if (!chain || chain.owner !== owner || chain.updated + SESSION_TTL_MS <= now) throw expired();
    // JSON.parse gave this read its own copy. Never persist reconstructed
    // frames or put an unbounded history into the model's context.
    const earlier: string[] = [];
    const live = Object.values(chain.nodes);
    if (lookup && chain.chain.graph && live.length >= FRAME_WINDOW && live[0]!.ordinal > 1) {
      // Each completed batch already has a replay receipt for lost responses.
      // Consult only this reader's still-live receipts for this exact path.
      const first = live[0]!.ordinal, retired = new Map<string, FlowFrame>();
      for (const op of Object.values(document!.operations)) {
        const result = op.result;
        if (!result || op.chainId !== id || result.chainId !== id || op.updated + SESSION_TTL_MS <= now ||
            result.version !== chain.chain.version || result.contentScope?.fingerprint !== chain.chain.contentScope?.fingerprint) continue;
        for (const frame of result.frames) {
          if (frame.ready && frame.ordinal < first && !chain.nodes[frame.id]) retired.set(frame.id, frame);
        }
      }
      const older = [...retired.values()].sort((a, b) => a.ordinal - b.ordinal);
      if (lookup === 'next') {
        earlier.push(...older.slice(-FRAME_WINDOW).map(frame => frame.quote));
      } else {
        // A branch may start in the retired prefix or at the new left edge.
        // Restore only its predecessors, never the prepared future.
        const history = [...older, ...live];
        const index = history.findIndex(frame => frame.id === lookup.through);
        if (index >= 0) {
          const start = Math.max(0, index + 1 - FRAME_WINDOW);
          const prefix = history.slice(start, index + 1);
          // Retired predecessors are for local de-duplication only. Inherit
          // neither prefetched successors nor a second stored history.
          earlier.push(...history.slice(Math.max(0, start - FRAME_WINDOW), start).map(frame => frame.quote));
          chain.nodes = Object.fromEntries(prefix.map(frame => [frame.id, frame]));
          if (prefix.some((frame, i) => frame.ordinal !== i + 1)) chain.priorQuotesComplete = false;
        }
      }
    }
    return { chain, earlier };
  }
  return {
    async getChain(owner: string, id: string | undefined, through?: string) {
      return (await readChain(owner, id, through ? { through } : undefined)).chain;
    },
    getContinuation(owner: string, id: string | undefined, through?: string) {
      return readChain(owner, id, through ? { through } : 'next');
    },
    reserve(owner: string, input: { requestId: string; fingerprint: string; key: string; includeVerifiedBranches?: boolean }) {
      return mutate<Reservation>(owner, (document, now) => {
        const requestKey = 'request:' + input.requestId;
        const previous = document.requests[requestKey];
        if (previous && (previous.fingerprint !== input.fingerprint || previous.key !== input.key)) {
          throw new FlowError('REQUEST_REUSED', '这次请求的内容发生变化，请重新展开。', 409);
        }
        const operation = document.operations[input.key];
        if (operation?.result) {
          document.requests[requestKey] = { fingerprint: input.fingerprint, key: input.key, updated: now };
          return { result: clone(operation.result), lease: null, chain: null, semantics: clone(document.semantics || []) };
        }
        if (operation && operation.expiresAt > now) throw new FlowError('CHAIN_BUSY', '这条联系正在展开。', 409);
        const next: Operation = { ...operation, version: (operation?.version || 0) + 1, holder: options.createId(), expiresAt: now + leaseMs, updated: now };
        document.operations[input.key] = next;
        document.requests[requestKey] = { fingerprint: input.fingerprint, key: input.key, updated: now };
        const chain = next.chainId ? document.chains[next.chainId] : null;
        return { lease: { key: input.key, holder: next.holder, version: next.version, expiresAt: next.expiresAt }, result: null,
          ...(next.declined ? { declined: [...next.declined] } : {}),
          chain: chain ? clone(chain) : null, semantics: clone(document.semantics || []),
          ...(input.includeVerifiedBranches && !chain ? { verifiedBranches: clone(document.verifiedBranches || []) } : {}) };
      });
    },
    // An editorial reading has no draft. Persist the complete chain and
    // its replay result together, without a second round trip through Redis.
    commitOpening(owner: string, lease: OperationLease, state: StoredChain, signal: AbortSignal, parent?: ParentEdge) {
      return mutate(owner, (document, now) => {
        const operation = document.operations[lease.key]!;
        const { chain } = state;
        if (!lease.key.startsWith(parent ? 'branch:' : 'open:') || lease.key !== state.generationKey || state.owner !== owner ||
            chain.parentChainId !== (parent?.id ?? null) || chain.seed || chain.frames.length !== 1 || !chain.frames[0]?.ready ||
            chain.frames[0].provenance !== 'curated' || operation.chainId || document.chains[chain.chainId]) throw expired();
        if (parent) connectParent(document, owner, parent, chain.chainId, now);
        document.chains[chain.chainId] = { ...state, initial: chain, updated: now };
        operation.result = chain;
        operation.chainId = chain.chainId;
        operation.expiresAt = 0;
        operation.updated = now;
        return clone(chain);
      }, lease, signal);
    },
    commitHead(owner: string, lease: OperationLease, state: StoredChain, parent?: ParentEdge) {
      return mutate(owner, (document, now) => {
        if (state.owner !== owner) throw expired();
        if (parent) connectParent(document, owner, parent, state.chain.chainId, now);
        const existing = document.chains[state.chain.chainId];
        const saved = { ...clone(state), branches: { ...state.branches, ...existing?.branches }, updated: now };
        document.chains[state.chain.chainId] = saved;
        document.operations[lease.key]!.chainId = state.chain.chainId;
        return clone(saved);
      }, lease);
    },
    commitProgress(owner: string, lease: OperationLease, state: StoredChain, expectedCursor: string | null) {
      return mutate(owner, (document, now) => {
        const current = document.chains[state.chain.chainId];
        if (!current || current.owner !== owner) throw expired();
        if (current.chain.cursor !== expectedCursor) throw new FlowError('CURSOR_CHANGED', '阅读进度已更新，请继续当前经文。', 409);
        for (const frame of state.chain.frames) {
          const old = current.nodes[frame.id];
          if (old && (old.quote !== frame.quote || old.textHash !== frame.textHash || old.sourceId !== frame.sourceId)) {
            throw new FlowError('FRAME_CHANGED', '经句身份发生变化，已保留原来的阅读。', 409);
          }
          for (const surface of ['meaning', 'reflection'] as const) {
            if (old?.settled?.[surface] && old[surface] !== frame[surface]) throw new FlowError('FRAME_CHANGED', '已读的段落发生变化，已保留原来的阅读。', 409);
          }
        }
        const saved = { ...clone(state), branches: { ...current.branches }, updated: now };
        document.chains[state.chain.chainId] = saved;
        document.operations[lease.key]!.chainId = state.chain.chainId;
        return clone(saved);
      }, lease);
    },
    commitComplete(owner: string, lease: OperationLease, state: StoredChain, expectedCursor: string | null,
      verifiedBranchVersion?: string, signal?: AbortSignal) {
      return mutate(owner, (document, now) => {
        const current = document.chains[state.chain.chainId];
        if (!current || current.owner !== owner) throw expired();
        if (current.chain.cursor !== expectedCursor) throw new FlowError('CURSOR_CHANGED', '阅读进度已更新，请继续当前经文。', 409);
        // A child can be created from the committed head during generation.
        // Always retain those freshly committed edges, not a worker's old copy.
        const saved = { ...clone(state), branches: { ...current.branches }, updated: now };
        document.semantics = retainSemantics(document.semantics || [], state.chain.frames, now, state.chain.contentScope?.fingerprint);
        const pending = current.pendingVerifiedBranch, frame = saved.chain.frames[0];
        if (!current.initial && lease.key.startsWith('branch:') && lease.key === current.generationKey &&
            pending && pending.version === verifiedBranchVersion && frame?.ready === true && frame.provenance === 'model') {
          const { sourceId, corpusVersion, textHash, quoteStart, quoteEnd, quote } = frame;
          const entry = { ...pending, target: { sourceId, corpusVersion, textHash, quoteStart, quoteEnd, quote }, updated: now };
          document.verifiedBranches = [...(document.verifiedBranches || []).filter(item => item.signature !== entry.signature), entry]
            .slice(-VERIFIED_BRANCH_LIMIT);
        }
        delete saved.pendingVerifiedBranch;
        document.chains[state.chain.chainId] = saved;
        const operation = document.operations[lease.key]!;
        delete operation.declined;
        operation.result = clone(state.chain); operation.chainId = state.chain.chainId;
        operation.expiresAt = 0; operation.updated = now;
        return clone(saved.chain);
      }, lease, signal);
    },
    renew(owner: string, lease: OperationLease) {
      return mutate(owner, (document, now) => {
        const operation = document.operations[lease.key]!;
        operation.expiresAt = now + leaseMs; operation.updated = now;
        return { ...lease, expiresAt: operation.expiresAt };
      }, lease);
    },
    async release(owner: string, lease: OperationLease, declined?: string[]) {
      try {
        return await mutate(owner, (document, now) => {
          const operation = document.operations[lease.key]!;
          // One retry can try another passage, without mistaking a rejected
          // draft for something the reader has actually seen.
          if (declined && lease.key.startsWith('next:')) operation.declined = declined.slice(0, 2);
          operation.expiresAt = 0; operation.updated = now;
          return true;
        }, lease);
      } catch (error) { if (error instanceof FlowError && error.code === 'OPERATION_EXPIRED') return false; throw error; }
    },
  };
}
export type FlowSessionStore = ReturnType<typeof createSessionStore>;
