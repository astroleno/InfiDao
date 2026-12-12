import type { BrowserFlowBatch, RemoteFlowProvider } from './provider';
import { currentContentPacks } from './content-preference';
import type { FlowEvent } from '../flow/contracts';

type NextInput = { chainId: string; cursor: string };
const copy = (chain: BrowserFlowBatch) => structuredClone(chain);
// Failures another attempt can fix: a slow or malformed model answer, or a
// draft the review rejected. Budget, cancellation and stale cursors are not.
const RETRYABLE = new Set(['MODEL_TIMEOUT', 'TIMEOUT', 'MODEL_UNAVAILABLE', 'MODEL_INVALID', 'MODEL_TRUNCATED',
  'RELATION_UNVERIFIED', 'UNVERIFIED_QUOTE', 'UNAVAILABLE']);
const retryable = (error: { code?: string; cancelled?: boolean } | undefined) => !!error?.code && !error.cancelled && RETRYABLE.has(error.code);

/** One verified continuation, scoped to this provider and exact source cursor. */
export function withPreparedContinuation(provider: RemoteFlowProvider, now = Date.now,
  warm?: (batch: BrowserFlowBatch, current: () => boolean) => Promise<void>) {
  type Hooks = Parameters<RemoteFlowProvider['next']>[1];
  type Slot = { key: string; created: number; task: ReturnType<RemoteFlowProvider['next']>; consumed: boolean; finished: boolean;
    subscribe: (hooks: Hooks) => void };
  let slot: Slot | null = null;
  let attempted: string | null = null;
  // One extra attempt per cursor keeps a single failure from ending the
  // reading, while a cursor that keeps failing still costs a bounded amount.
  let retried: string | null = null;
  const keyOf = (input: NextInput) => JSON.stringify([input.chainId, input.cursor, currentContentPacks()]);
  const cancelPreparation = () => {
    const previous = slot; slot = null;
    // A consumed request is now owned and cancelled by the reading controller.
    if (previous && !previous.consumed) previous.task.cancel();
  };
  return {
    ...provider,
    cancelPreparation,
    suspendPreparation() { if (slot && !slot.finished) cancelPreparation(); },
    prepareNext(input: NextInput) { prepare(input); },
    next(input: NextInput, hooks?: Parameters<RemoteFlowProvider['next']>[1]) {
      const pending = slot;
      if (pending?.key === keyOf(input) && now() - pending.created < 5 * 60_000) {
        slot = null; pending.consumed = true;
        // Preparation stays invisible until demand takes ownership. Replay its
        // latest verified paragraph, then forward the remaining live progress.
        pending.subscribe(hooks);
        let owned = pending.task, cancelled = false;
        const result = pending.task.then(copy).catch(error => {
          if (cancelled) throw error;
          // Preparation may still be waiting for its stricter preflight when
          // the reader clicks. That declined hold spent no model calls.
          if (error.code !== 'BUDGET_REACHED') {
            if (!retryable(error) || retried === pending.key) throw error;
            retried = pending.key;
          }
          owned = provider.next(input, hooks);
          return owned;
        });
        return Object.assign(result, { cancel: () => { cancelled = true; pending.subscribe(undefined); owned.cancel(); } });
      }
      cancelPreparation();
      // A tap can beat prefetch entirely. Give an unseen, declined draft
      // the same single chance to use a different shortlist. Once any
      // paragraph is on screen only the reader may choose to retry it.
      const key = keyOf(input);
      if (retried === key) return provider.next(input, hooks);
      let cancelled = false, visible = false;
      let owned = provider.next(input, hooks?.onEvent ? { ...hooks, onEvent(event) {
        visible = true;
        hooks.onEvent?.(event);
      } } : hooks);
      const result = owned.catch(error => {
        if (cancelled || visible || error.cancelled || error.code !== 'RELATION_UNVERIFIED' ||
            keyOf(input) !== key || retried === key) throw error;
        retried = key;
        // The new request has its own transport ID. Its events still belong
        // to the original interaction in the reading controller.
        owned = provider.next(input, { onEvent(event) {
          if (!cancelled) hooks?.onEvent?.({ ...event, requestId: hooks.requestId || event.requestId });
        } });
        return owned;
      });
      return Object.assign(result, { cancel: () => { cancelled = true; owned.cancel(); } });
    },
    open(...args: Parameters<RemoteFlowProvider['open']>) { cancelPreparation(); return provider.open(...args); },
    resume(...args: Parameters<RemoteFlowProvider['resume']>) { cancelPreparation(); return provider.resume(...args); },
    branch(...args: Parameters<RemoteFlowProvider['branch']>) { cancelPreparation(); return provider.branch(...args); },
  };

  function prepare(input: NextInput) {
    const key = keyOf(input);
    if (attempted === key) return;
    cancelPreparation(); attempted = key;
    let progress: FlowEvent | undefined, listener: Hooks;
    const forward = (event: FlowEvent) => {
      if (listener?.onEvent) listener.onEvent({ ...structuredClone(event), requestId: listener.requestId || event.requestId });
    };
    // The server pins the original quotation before the gloss is ready.
    // Fetch its glyphs once, without rendering an unfinished explanation.
    let warmed: string | undefined;
    const warmCurrent = (chain: BrowserFlowBatch) => {
      const current = () => slot === pending && keyOf(input) === key;
      const quote = chain.frames[0]?.quote;
      if (!warm || !quote || quote === warmed || chain.chainId !== input.chainId || !current()) return;
      warmed = quote;
      void warm(chain, current).catch(() => {});
    };
    const request = provider.next({ ...input, prefetch: true }, { onEvent(event) {
      if (!['head', 'progress', 'frame'].includes(event.type)) return;
      progress = structuredClone(event);
      if (event.type === 'head' || event.type === 'frame' || (event.type === 'progress' && !warmed)) {
        queueMicrotask(() => warmCurrent(event.chain));
      }
      forward(event);
    } });
    const task = Object.assign(request.then(chain => {
      if (chain.chainId !== input.chainId || chain.frames.some(frame => frame.ready === false)) {
        throw Object.assign(new Error('经文尚未核验完整，可以继续阅读原句。'), { code: 'INVALID_RESPONSE' });
      }
      return chain;
    }), { cancel: () => request.cancel() });
    const pending: Slot = { key, created: now(), task, consumed: false, finished: false,
      subscribe(hooks) { listener = hooks; if (progress && listener) forward(progress); } };
    slot = pending;
    // A background failure never becomes an error overlay. One retryable
    // failure is prepared once more while the reader is still reading; a
    // second is delivered on demand.
    void task.then(chain => {
      pending.finished = true;
      warmCurrent(chain);
    }, error => {
      // A failed background stream may have produced a partial paragraph.
      // Do not replay it to a reader arriving after the failure.
      progress = undefined;
      pending.finished = true;
      if (slot !== pending) return;
      // The extra foreground hold may decline preparation while two calls
      // remain available for an explicit continuation.
      if (error.code === 'BUDGET_REACHED') { slot = null; return; }
      if (retryable(error) && retried !== key) {
        retried = key; slot = null; attempted = null;
        prepare(input);
      }
    });
  }
}
