/** @jest-environment node */
import { withPreparedContinuation } from '@/lib/flow-browser/prepared-provider';
import type { BrowserFlowBatch, RemoteFlowProvider } from '@/lib/flow-browser/provider';

const input = { chainId: 'chain', cursor: 'cursor' };
const batch = { chainId: 'chain', kind: 'remote', frames: [{ ready: true, quote: '物有本末。' }], cursor: 'next' } as BrowserFlowBatch;
function fixture() {
  let resolve!: (value: BrowserFlowBatch) => void, reject!: (error: unknown) => void;
  const cancel = jest.fn(() => reject(Object.assign(new Error('cancelled'), { cancelled: true })));
  const task = Object.assign(new Promise<BrowserFlowBatch>((yes, no) => { resolve = yes; reject = no; }), { cancel });
  const next = jest.fn(() => task);
  const raw = { next, open: jest.fn(), branch: jest.fn(), resume: jest.fn() } as unknown as RemoteFlowProvider;
  let time = 0;
  return { provider: withPreparedContinuation(raw, () => time), raw, next, cancel, resolve, reject, expire: () => { time = 300_001; } };
}

test('one preparation is shared by an early click without extra calls or speculative events', async () => {
  const f = fixture(), onEvent = jest.fn();
  f.provider.prepareNext(input); f.provider.prepareNext(input);
  expect(f.next).toHaveBeenCalledTimes(1); expect(f.next).toHaveBeenCalledWith({ ...input, prefetch: true }, { onEvent: expect.any(Function) });
  const demand = f.provider.next(input, { onEvent });
  f.provider.cancelPreparation(); expect(f.cancel).not.toHaveBeenCalled();
  f.resolve(batch);
  expect(await demand).toEqual(batch); expect(onEvent).not.toHaveBeenCalled();
  expect(f.next).toHaveBeenCalledTimes(1);
});

test('ready cache is delivered as a copy; a second cursor does not consume it', async () => {
  const f = fixture(); f.provider.prepareNext(input); f.resolve(batch);
  const result = await f.provider.next(input); result.frames[0]!.quote = '改动';
  expect(batch.frames[0]!.quote).toBe('物有本末。');
  f.provider.next({ ...input, cursor: 'other' }); expect(f.next).toHaveBeenCalledTimes(2);
});

const failing = (code: string) => Object.assign(Promise.reject(Object.assign(new Error(code), { code })), { cancel: jest.fn() });

test('a failed preparation is prepared once more in the background before the reader arrives', async () => {
  const f = fixture(); f.provider.prepareNext(input);
  f.next.mockReturnValueOnce(Object.assign(Promise.resolve(batch), { cancel: jest.fn() }));
  f.reject(Object.assign(new Error('unverified'), { code: 'RELATION_UNVERIFIED' }));
  await Promise.resolve(); await Promise.resolve();
  expect(f.next).toHaveBeenCalledTimes(2); expect((f.next.mock.calls[1] as unknown[])[0]).toEqual({ ...input, prefetch: true });
  expect(await f.provider.next(input)).toEqual(batch);
  expect(f.next).toHaveBeenCalledTimes(2);
});

test('a second failure for the same cursor is surfaced on demand without further calls', async () => {
  const f = fixture(); f.provider.prepareNext(input);
  const again = failing('MODEL_TIMEOUT'); again.catch(() => {});
  f.next.mockReturnValueOnce(again);
  f.reject(Object.assign(new Error('unverified'), { code: 'RELATION_UNVERIFIED' }));
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
  f.provider.prepareNext(input);
  await expect(f.provider.next(input)).rejects.toMatchObject({ code: 'MODEL_TIMEOUT' });
  expect(f.next).toHaveBeenCalledTimes(2);
});

test('a reader already waiting on a failing preparation gets one fresh attempt', async () => {
  const f = fixture(); f.provider.prepareNext(input);
  const demand = f.provider.next(input);
  f.next.mockReturnValueOnce(Object.assign(Promise.resolve(batch), { cancel: jest.fn() }));
  f.reject(Object.assign(new Error('timeout'), { code: 'MODEL_TIMEOUT' }));
  expect(await demand).toEqual(batch);
  expect(f.next).toHaveBeenCalledTimes(2); expect((f.next.mock.calls[1] as unknown[])[0]).toEqual(input);
});

test.each(['CURSOR_CHANGED', 'CHAIN_EXPIRED', 'CONTENT_SCOPE_CHANGED'])('%s is never retried', async code => {
  const f = fixture(); f.provider.prepareNext(input);
  f.reject(Object.assign(new Error(code), { code }));
  await Promise.resolve(); await Promise.resolve();
  await expect(f.provider.next(input)).rejects.toMatchObject({ code });
  expect(f.next).toHaveBeenCalledTimes(1);
});

test('a declined background budget allows an explicit continuation with the normal hold', async () => {
  const f = fixture(); f.provider.prepareNext(input);
  f.reject(Object.assign(new Error('budget'), { code: 'BUDGET_REACHED' }));
  await Promise.resolve(); await Promise.resolve();
  await expect(f.provider.next(input)).rejects.toMatchObject({ code: 'BUDGET_REACHED' });
  expect(f.next).toHaveBeenCalledTimes(2); expect(f.next.mock.calls[1]).toEqual([input, undefined]);
});

test('a click already waiting on a declined preparation can use the normal foreground hold', async () => {
  const f = fixture(); f.provider.prepareNext(input);
  const demand = f.provider.next(input);
  const foreground = Object.assign(Promise.resolve(batch), { cancel: jest.fn() });
  f.next.mockReturnValueOnce(foreground);
  f.reject(Object.assign(new Error('preflight'), { code: 'BUDGET_REACHED' }));
  expect(await demand).toEqual(batch); expect(f.next).toHaveBeenCalledTimes(2);
});

test('cancellation prevents a declined preparation from starting a foreground fallback', async () => {
  const f = fixture(); f.provider.prepareNext(input); const demand = f.provider.next(input);
  demand.cancel(); await expect(demand).rejects.toMatchObject({ cancelled: true });
  expect(f.next).toHaveBeenCalledTimes(1);
});

test.each(['open', 'branch', 'resume'] as const)('%s cancels the old background work', method => {
  const f = fixture(); f.provider.prepareNext(input);
  (f.provider[method] as Function)('new'); expect(f.cancel).toHaveBeenCalledTimes(1);
});

test('manual cancellation and stale cache cannot deliver an old preparation', () => {
  const f = fixture(); f.provider.prepareNext(input); f.expire();
  void f.provider.next(input).catch(() => {});
  expect(f.cancel).toHaveBeenCalledTimes(1); expect(f.next).toHaveBeenCalledTimes(2);
});

test('cancelling a demanded preparation aborts the original request', async () => {
  const f = fixture(); f.provider.prepareNext(input); const demand = f.provider.next(input);
  demand.cancel(); await expect(demand).rejects.toMatchObject({ cancelled: true });
  expect(f.cancel).toHaveBeenCalledTimes(1);
});

test('an incomplete or wrong-chain result is never accepted into the prepared cache', async () => {
  const f = fixture(); f.provider.prepareNext(input); f.resolve({ ...batch, frames: [{ ...batch.frames[0]!, ready: false }] });
  await expect(f.provider.next(input)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
});

test('brief backgrounding retains an already verified result but cancels unfinished work', async () => {
  const ready = fixture(); ready.provider.prepareNext(input); ready.resolve(batch);
  await Promise.resolve(); await Promise.resolve();
  ready.provider.suspendPreparation(); expect(ready.cancel).not.toHaveBeenCalled();
  expect(await ready.provider.next(input)).toEqual(batch); expect(ready.next).toHaveBeenCalledTimes(1);
  const pending = fixture(); pending.provider.prepareNext(input); pending.provider.suspendPreparation();
  expect(pending.cancel).toHaveBeenCalledTimes(1);
});

test('taking over a preparation replays its last paragraph then forwards live progress under the demand id', async () => {
  const f = fixture(), onEvent = jest.fn();
  f.provider.prepareNext(input);
  const emit = (f.next.mock.calls[0] as unknown as [unknown, { onEvent: Function }])[1].onEvent;
  const partial = { ...batch, frames: [{ ...batch.frames[0]!, ready: false }] };
  emit({ type: 'head', requestId: 'preparing', chain: partial });
  expect(onEvent).not.toHaveBeenCalled();
  const demand = f.provider.next(input, { requestId: 'reading', onEvent });
  expect(onEvent).toHaveBeenLastCalledWith({ type: 'head', requestId: 'reading', chain: partial });
  emit({ type: 'progress', requestId: 'preparing', chain: partial });
  expect(onEvent.mock.calls.map(([event]) => event.requestId)).toEqual(['reading', 'reading']);
  demand.cancel();
  emit({ type: 'frame', requestId: 'preparing', chain: batch });
  await expect(demand).rejects.toMatchObject({ cancelled: true });
  expect(onEvent).toHaveBeenCalledTimes(2);
});

test('a failed background retry cannot flash a partial head on later demand', async () => {
  const f = fixture(), onEvent = jest.fn();
  f.provider.prepareNext(input);
  f.reject(Object.assign(new Error('unverified'), { code: 'RELATION_UNVERIFIED' }));
  const retry = fixture();
  f.next.mockReturnValueOnce(retry.next());
  await Promise.resolve(); await Promise.resolve();
  const emit = (f.next.mock.calls[1] as unknown as [unknown, { onEvent: Function }])[1].onEvent;
  emit({ type: 'head', requestId: 'retry', chain: { ...batch, frames: [{ ...batch.frames[0], ready: false }] } });
  retry.reject(Object.assign(new Error('incomplete'), { code: 'MODEL_INVALID' }));
  await Promise.resolve(); await Promise.resolve();
  await expect(f.provider.next(input, { onEvent })).rejects.toMatchObject({ code: 'MODEL_INVALID' });
  expect(onEvent).not.toHaveBeenCalled();
  expect(f.next).toHaveBeenCalledTimes(2);
});

test('only warm a completed, unclaimed continuation and stop warming when ownership moves', async () => {
  const f = fixture(), warm = jest.fn(async (_batch: BrowserFlowBatch, _current: () => boolean) => {});
  const provider = withPreparedContinuation(f.raw, Date.now, warm);
  provider.prepareNext(input);
  expect(warm).not.toHaveBeenCalled();
  f.resolve(batch);
  await Promise.resolve(); await Promise.resolve();
  expect(warm).toHaveBeenCalledTimes(1);
  const current = warm.mock.calls[0]![1];
  expect(current()).toBe(true);
  await provider.next(input);
  expect(current()).toBe(false);
});

test('a direct continuation before prefetch retries an unseen rejection once and keeps its interaction ID', async () => {
  const f = fixture(), second = fixture(), onEvent = jest.fn();
  const result = f.provider.next(input, { requestId: 'reader', onEvent });
  f.next.mockReturnValueOnce(second.next());
  f.reject({ code: 'RELATION_UNVERIFIED' });
  await Promise.resolve();
  expect(f.next).toHaveBeenCalledTimes(2);
  const retry = (f.next.mock.calls[1] as unknown as [unknown, { onEvent: Function; requestId?: string }])[1];
  expect(retry.requestId).toBeUndefined();
  retry.onEvent({ type: 'frame', requestId: 'retry', chain: batch });
  expect(onEvent).toHaveBeenCalledWith({ type: 'frame', requestId: 'reader', chain: batch });
  second.reject({ code: 'RELATION_UNVERIFIED' });
  await expect(result).rejects.toMatchObject({ code: 'RELATION_UNVERIFIED' });
  expect(f.next).toHaveBeenCalledTimes(2);
});

test('a visible paragraph, cancellation or budget denial prevents a blind foreground retry', async () => {
  for (const reason of ['progress', 'cancel', 'budget']) {
    const f = fixture();
    const result = f.provider.next(input, { onEvent: jest.fn() });
    if (reason === 'progress') {
      const hooks = (f.next.mock.calls[0] as unknown as [unknown, { onEvent: Function }])[1];
      hooks.onEvent({ type: 'head', requestId: 'reader', chain: batch });
    }
    if (reason === 'cancel') result.cancel();
    f.reject({ code: reason === 'budget' ? 'BUDGET_REACHED' : 'RELATION_UNVERIFIED' });
    await expect(result).rejects.toBeDefined();
    expect(f.next).toHaveBeenCalledTimes(1);
  }
});

test('warm a pinned quote during explanation exactly once, never after a change of path', async () => {
  const warm = jest.fn(async (_batch: BrowserFlowBatch, _current: () => boolean) => {});
  for (const cancel of [true, false]) {
    const f = fixture(), provider = withPreparedContinuation(f.raw, Date.now, warm);
    provider.prepareNext(input);
    const emit = (f.next.mock.calls[0] as unknown as [unknown, { onEvent: Function }])[1].onEvent;
    const partial = { ...batch, frames: [{ ...batch.frames[0]!, ready: false }] };
    emit({ type: 'head', requestId: 'preparing', chain: partial });
    if (cancel) provider.cancelPreparation();
    await Promise.resolve();
    if (cancel) { expect(warm).not.toHaveBeenCalled(); continue; }
    expect(warm).toHaveBeenCalledWith(partial, expect.any(Function));
    emit({ type: 'frame', requestId: 'preparing', chain: batch });
    f.resolve(batch);
    await Promise.resolve(); await Promise.resolve();
    expect(warm).toHaveBeenCalledTimes(1);
    provider.cancelPreparation();
    expect(warm.mock.calls[0]![1]()).toBe(false);
  }
});
