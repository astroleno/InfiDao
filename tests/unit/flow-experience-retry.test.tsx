import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FlowExperience } from '@/components/flow/FlowExperience';
import { QUOTE_HOLD_MS } from '@/components/flow/useLoadingHandoff';
import { readingStorage, type FlowPathRecord } from '@/lib/flow-browser/storage';

const mockRecord: FlowPathRecord = {
  pathId: 'retry-root', parentPathId: null, sourceLabel: '大学', createdAt: 1, updatedAt: 1,
  chain: { chainId: 'retry-chain', kind: 'remote', exhausted: false, cursor: 'c1', frames: [{ id: 'first', quote: '知止。', fullText: '知止。', source: '大学', chapterLabel: '经一章', quoteStart: 0, quoteEnd: 3 }] },
  snapshot: { version: 1, position: 0, rowOffset: 0, ambientPhase: 0, paused: false, sourceOpen: false, activeFrameId: 'first', readingPositions: {}, ribbon: null },
} as FlowPathRecord;

const mockSelection = { pathId: mockRecord.pathId, frameId: 'first', anchorId: 'text:1:2', label: '止',
  selection: { start: 1, end: 2, textHash: 'first', corpusVersion: 'v1' } };
const mockChild: FlowPathRecord = {
  ...mockRecord, pathId: 'retry-child', parentPathId: mockRecord.pathId,
  parentEntry: { fromFrameId: mockSelection.frameId, anchorId: mockSelection.anchorId,
    label: mockSelection.label, selection: mockSelection.selection },
  chain: { ...mockRecord.chain, chainId: 'retry-child-chain', frames: [
    { ...mockRecord.chain.frames[0]!, id: 'second', quote: '本末。', fullText: '本末。', ready: false },
  ] },
};
jest.mock('@/lib/flow-browser/storage', () => ({
  ...jest.requireActual('@/lib/flow-browser/storage'),
  loadPath: async (id: string) => id === mockRecord.pathId ? mockRecord : null,
}));

const mockRetry = jest.fn(async () => {});
let mockHost: any;
let mockReadNext: () => void;
let mockScroll: (top: number) => void;
const mockCheckpoint = jest.fn(async (): Promise<boolean | void> => {});
let mockStorageWarning = false;
let mockVisualReady: (surface: 'native' | 'canvas') => void;
jest.mock('@/lib/flow-browser/controller-host', () => ({
  createBrowserController: (host: any) => {
    mockHost = host;
    let record = mockRecord;
    return {
      async start() {
        await host.present(mockRecord, { current: () => true, navigation: 'replace' });
        host.state({ record: mockRecord, busy: false, pending: false, error: null, storageWarning: false });
      },
      retry: mockRetry, branch: async () => {}, getState: () => ({ record, storageWarning: mockStorageWarning }),
      async checkpoint() {
        record = { ...record, snapshot: host.capture() };
        return mockCheckpoint();
      }, dispose() {}, setVisible() {}, cancelPreparation() {},
    };
  },
}));
jest.mock('@/components/flow/FlowStream', () => ({ FlowStream: (props: any) => {
  mockVisualReady = props.onVisualReady;
  mockReadNext = () => props.onRead(props.entries[1]);
  mockScroll = props.onScroll;
  // Any press inside the stream holds the reading still, including a press
  // that lands on the error's own buttons.
  return <section data-testid="stream" data-paused={String(props.paused)} onPointerDown={() => props.onPause()}>
    <button type="button" onClick={() => void props.onBranch(mockSelection)}>止</button>
    {props.waiting}{props.firstHint}
  </section>;
} }));
jest.mock('@/components/flow/SeedSheet', () => ({ SeedSheet: () => null }));

const originalMedia = Object.getOwnPropertyDescriptor(window, 'matchMedia');
const media = (matches: boolean) => Object.defineProperty(window, 'matchMedia', { configurable: true,
  value: () => ({ matches, addEventListener() {}, removeEventListener() {} }) });
beforeEach(() => {
  mockRetry.mockClear();
  mockCheckpoint.mockClear();
  media(false);
  jest.spyOn(readingStorage, 'hintSeen').mockResolvedValue(true);
  jest.spyOn(readingStorage, 'listBookmarks').mockResolvedValue([]);
});
afterEach(() => {
  jest.restoreAllMocks();
  if (originalMedia) Object.defineProperty(window, 'matchMedia', originalMedia);
  else Reflect.deleteProperty(window, 'matchMedia');
});

async function failContinuation() {
  render(<FlowExperience />);
  await waitFor(() => expect(screen.getByTestId('stream')).toBeInTheDocument());
  act(() => mockHost.state({ record: mockRecord, busy: false, pending: false, storageWarning: false,
    error: { code: 'RELATION_UNVERIFIED', message: '这次生成的联系未通过核验，可以换个词，或重试。' } }));
  const retry = await screen.findByRole('button', { name: '重试' });
  fireEvent.pointerDown(retry);
  expect(screen.getByTestId('stream')).toHaveAttribute('data-paused', 'true');
  fireEvent.click(retry);
}

test('retrying a failed continuation lets the reading flow on instead of leaving it held at the end', async () => {
  await failContinuation();
  expect(mockRetry).toHaveBeenCalledTimes(1);
  expect(screen.getByTestId('stream')).toHaveAttribute('data-paused', 'false');
});

test('with reduced motion a retry never starts automatic movement', async () => {
  media(true);
  await failContinuation();
  expect(mockRetry).toHaveBeenCalledTimes(1);
  expect(screen.getByTestId('stream')).toHaveAttribute('data-paused', 'true');
});

test('idle ticks skip unchanged paths, but failed saves, motion and final cleanup still checkpoint', async () => {
  jest.useFakeTimers();
  try {
    media(true);
    const view = render(<FlowExperience />);
    await screen.findByText('知止。', { selector: 'p' });
    act(() => mockVisualReady('native'));
    const tick = () => act(async () => { await jest.advanceTimersByTimeAsync(2500); });
    await tick();
    expect(mockCheckpoint).toHaveBeenCalledTimes(1);
    await tick();
    await tick();
    expect(mockCheckpoint).toHaveBeenCalledTimes(1);
    mockCheckpoint.mockRejectedValueOnce(new Error('disk full'));
    act(() => mockScroll(440));
    await tick();
    expect(mockCheckpoint).toHaveBeenCalledTimes(2);
    await tick();
    expect(mockCheckpoint).toHaveBeenCalledTimes(3);
    await tick();
    expect(mockCheckpoint).toHaveBeenCalledTimes(3);
    view.unmount();
    expect(mockCheckpoint).toHaveBeenCalledTimes(4);
  } finally { jest.useRealTimers(); }
});

test('failed disk writes back off, then park after a durable checkpoint even when the session warning remains', async () => {
  jest.useFakeTimers();
  try {
    media(true);
    const view = render(<FlowExperience />);
    await screen.findByText('知止。', { selector: 'p' });
    act(() => mockVisualReady('native'));
    const tick = (n = 1) => act(async () => { await jest.advanceTimersByTimeAsync(2500 * n); });
    mockStorageWarning = true;
    mockCheckpoint.mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('disk full'))
      .mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await tick(2); // Initial failure and one early retry.
    expect(mockCheckpoint).toHaveBeenCalledTimes(2);
    act(() => mockScroll(120));
    await tick();
    expect(mockCheckpoint).toHaveBeenCalledTimes(2);
    await tick(4);
    expect(mockCheckpoint).toHaveBeenCalledTimes(3);
    await tick(20);
    expect(mockCheckpoint).toHaveBeenCalledTimes(4);
    act(() => mockScroll(240));
    await tick();
    expect(mockCheckpoint).toHaveBeenCalledTimes(5);
    view.unmount();
    expect(mockCheckpoint).toHaveBeenCalledTimes(6);
  } finally {
    mockStorageWarning = false;
    jest.useRealTimers();
  }
});

test('the first hint waits for the outgoing overlay, yields to connection status, and remembers dismissal', async () => {
  jest.useFakeTimers();
  try {
    jest.mocked(readingStorage.hintSeen).mockResolvedValue(false);
    const dismiss = jest.spyOn(readingStorage, 'dismissHint').mockResolvedValue({ persisted: true });
    const view = render(<FlowExperience />);
    await screen.findByText('知止。', { selector: 'p' });
    act(() => mockVisualReady('canvas'));
    act(() => jest.advanceTimersByTime(QUOTE_HOLD_MS));
    expect(view.container.querySelector('[data-phase="focus"]')).toBeInTheDocument();
    act(() => jest.advanceTimersByTime(300));
    expect(screen.queryByRole('button', { name: '知道了' })).not.toBeInTheDocument();

    const state = { record: mockRecord, busy: false, error: null, storageWarning: false };
    act(() => mockHost.state({ ...state, pending: true }));
    act(() => jest.advanceTimersByTime(200));
    expect(view.container.querySelector('[data-phase="focus"]')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '知道了' })).not.toBeInTheDocument();
    act(() => mockHost.state({ ...state, pending: false, error: { code: 'RELATION_UNVERIFIED', message: '联系待核对。' } }));
    expect(screen.queryByRole('button', { name: '知道了' })).not.toBeInTheDocument();
    act(() => mockHost.state({ ...state, pending: false }));
    expect(screen.getByText('点空白停驻，点词接续。')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '知道了' }));
    expect(dismiss).toHaveBeenCalledTimes(1);
    act(() => mockHost.state({ ...state, pending: true }));
    act(() => mockHost.state({ ...state, pending: false }));
    expect(screen.queryByRole('button', { name: '知道了' })).not.toBeInTheDocument();
    view.unmount();
  } finally { jest.useRealTimers(); }
});

test('native reduced-motion reveal provides only usable reading gestures', async () => {
  media(true);
  jest.mocked(readingStorage.hintSeen).mockResolvedValue(false);
  render(<FlowExperience />);
  await screen.findByText('知止。', { selector: 'p' });
  act(() => mockVisualReady('native'));
  expect(screen.queryByText('知止。', { selector: 'p' })).not.toBeInTheDocument();
  expect(screen.getByText('上下滑动阅读，点词接续。')).toBeInTheDocument();
});

test('prefetched entries do not swallow the gesture hint while the opening rises', async () => {
  media(true);
  jest.mocked(readingStorage.hintSeen).mockResolvedValue(false);
  const dismiss = jest.spyOn(readingStorage, 'dismissHint').mockResolvedValue({ persisted: true });
  render(<FlowExperience />);
  await screen.findByText('知止。', { selector: 'p' });
  const record = { ...mockRecord, chain: { ...mockRecord.chain, frames: [
    { ...mockRecord.chain.frames[0]!, meaning: '知道所向。', ready: true },
    { ...mockChild.chain.frames[0]!, ready: true, continuation: { fromFrameId: 'first', labels: ['知'] } },
  ] } };
  act(() => mockHost.update(record));
  expect(screen.queryByText('长按原文看释义。')).toBeNull();
  act(() => mockVisualReady('native'));
  expect(screen.getByText('长按原文看释义。')).toBeVisible();
  await act(async () => mockReadNext());
  expect(screen.queryByRole('button', { name: '知道了' })).toBeNull();
  expect(dismiss).not.toHaveBeenCalled();
});

test('a second paragraph quietly hides the opening hint without marking a word gesture as learned', async () => {
  media(true);
  jest.mocked(readingStorage.hintSeen).mockResolvedValue(false);
  const dismiss = jest.spyOn(readingStorage, 'dismissHint').mockResolvedValue({ persisted: true });
  render(<FlowExperience />);
  await screen.findByText('知止。', { selector: 'p' });
  act(() => mockVisualReady('native'));
  expect(screen.getByRole('button', { name: '知道了' })).toBeInTheDocument();
  const record = { ...mockRecord, chain: { ...mockRecord.chain, frames: [
    ...mockRecord.chain.frames, { ...mockChild.chain.frames[0]!, ready: true },
  ] } };
  await act(async () => { await mockHost.present(record, { current: () => true, navigation: 'replace' }); });
  expect(screen.queryByRole('button', { name: '知道了' })).not.toBeInTheDocument();
  expect(dismiss).not.toHaveBeenCalled();
});

test.each([false, true])('a verified word continuation consumes the hint before completion (late read: %s)', async late => {
  media(true);
  let resolveHint = () => {};
  const hintSeen = jest.mocked(readingStorage.hintSeen);
  if (late) hintSeen.mockReturnValue(new Promise(resolve => { resolveHint = () => resolve(false); }));
  else hintSeen.mockResolvedValue(false);
  const dismiss = jest.spyOn(readingStorage, 'dismissHint').mockResolvedValue({ persisted: true });
  render(<FlowExperience />);
  await screen.findByText('知止。', { selector: 'p' });
  act(() => mockVisualReady('native'));
  if (!late) expect(screen.getByRole('button', { name: '知道了' })).toBeInTheDocument();

  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '止' })); });
  const state = { record: mockChild, busy: false, pending: true, error: null, storageWarning: false };
  act(() => mockHost.state(state));
  expect(dismiss).not.toHaveBeenCalled();
  await act(async () => { await mockHost.present(mockChild, { current: () => true, navigation: 'push' }); });
  expect(dismiss).toHaveBeenCalledTimes(1);
  await act(async () => { resolveHint(); });
  act(() => mockHost.state({ ...state, pending: false }));
  expect(screen.queryByRole('button', { name: '知道了' })).not.toBeInTheDocument();
});
