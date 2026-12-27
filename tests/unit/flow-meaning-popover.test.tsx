import { act, fireEvent, render, screen } from '@testing-library/react';
import { MeaningPopover } from '@/components/flow/MeaningPopover';
import { FlowStream } from '@/components/flow/FlowStream';
import { entryKey, type StreamEntry } from '@/lib/flow-browser/continuity';
import type { FlowFrame } from '@/lib/flow/contracts';

jest.mock('@/lib/flow-browser/stream-glass', () => ({
  StreamGlass: jest.fn().mockImplementation(() => ({ draw: jest.fn(), destroy: jest.fn() })),
}));

const frame = { id: 'meaning-quote', source: '大学', chapterLabel: '经一章', quote: '知止。', fullText: '知止。',
  quoteStart: 0, quoteEnd: 3, lexicalBreaks: [0, 1, 2, 3], corpusVersion: 'v1', textHash: 'quote', anchors: [],
  meaning: '方向。', textBreaks: { meaning: [2, 3], reflection: [] }, ready: true } as unknown as FlowFrame;
const entry: StreamEntry = { pathId: 'root', chainId: 'chain', kind: 'remote', frame };
const props = { entries: [entry], activeKey: entryKey(entry), paused: true, reducedMotion: true, pending: false,
  connecting: null, restore: { revision: 0, top: 0 }, canContinue: false,
  onContinue: jest.fn(), onPrepareNext: jest.fn(), onPause: jest.fn(), onResume: jest.fn(), onRead: jest.fn(),
  onScroll: jest.fn(), onVisualReady: jest.fn(), onBranch: jest.fn(), sourceOpen: false,
  onToggleSource: jest.fn(), bookmarkKeys: new Set<string>(), onBookmark: jest.fn(), notesFrameId: null, notes: [],
  savingNote: false, onSaveNote: async () => {}, onDeleteNote: async () => {}, onUndoNote: async () => {}, onUpdateNote: async () => {} };
const pointer = (element: Element, type: string, x = 150, y = 300, at?: number) => {
  const event = new MouseEvent(type, { bubbles: true, button: 0, clientX: x, clientY: y });
  if (at !== undefined) Object.defineProperty(event, 'timeStamp', { value: at });
  return fireEvent(element, event);
};

beforeEach(() => { jest.clearAllMocks(); jest.useFakeTimers(); });
afterEach(() => jest.useRealTimers());

test('meaning stays outside the reading flow and a long press persists after release without branching', () => {
  const view = render(<FlowStream {...props} />);
  const word = screen.getByRole('button', { name: '知' });
  const panel = screen.getByRole('generic', { name: '经文阅读' });
  panel.scrollTop = 47;
  expect(word).not.toHaveFocus();
  expect(view.container.querySelector('[data-flow-surface="meaning"]')).toBeNull();
  expect(screen.queryByRole('button', { name: '方向' })).not.toBeInTheDocument();
  expect(view.container.querySelector('[data-flow-stream]')).toHaveAttribute('data-motion-variant', 'liquid-live');
  pointer(word, 'pointerdown');
  act(() => jest.advanceTimersByTime(449));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  act(() => jest.advanceTimersByTime(1));
  const dialog = screen.getByRole('dialog', { name: '大学 · 经一章 · 释义' });
  expect(dialog).toHaveAttribute('aria-modal', 'true');
  expect(panel).toHaveAttribute('inert');
  expect(screen.getByRole('button', { name: '关闭释义' })).toHaveFocus();
  pointer(word, 'pointerup');
  act(() => jest.advanceTimersByTime(500));
  fireEvent.click(word, { detail: 1 });
  expect(screen.getByRole('dialog')).toBe(dialog);
  expect(props.onBranch).not.toHaveBeenCalled();
  fireEvent.keyDown(dialog, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(panel).not.toHaveAttribute('inert'); expect(word).toHaveFocus();
  expect(panel.scrollTop).toBe(47); expect(props.onResume).not.toHaveBeenCalled();
});

test.each(['move', 'cancel', 'release', 'leave', 'wheel', 'hidden', 'blur'] as const)('%s cancels a pending long press', reason => {
  render(<FlowStream {...props} />);
  const word = screen.getByRole('button', { name: '知' });
  pointer(word, 'pointerdown');
  if (reason === 'move') pointer(word, 'pointermove', 150, 308);
  if (reason === 'cancel') pointer(word, 'pointercancel');
  if (reason === 'release') pointer(word, 'pointerup');
  if (reason === 'leave') pointer(word, 'pointerout', 400, 900);
  if (reason === 'wheel') fireEvent.wheel(word, { deltaY: 20 });
  if (reason === 'hidden') fireEvent(document, new Event('visibilitychange'));
  if (reason === 'blur') fireEvent(window, new Event('blur'));
  act(() => jest.advanceTimersByTime(500));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  if (reason === 'release') { fireEvent.click(word, { detail: 1 }); expect(props.onBranch).toHaveBeenCalledTimes(1); }
  if (reason === 'move') { fireEvent.click(word, { detail: 1 }); expect(props.onBranch).not.toHaveBeenCalled(); }
});

test('a consumed long press does not swallow the next pointer sequence or keyboard activation', () => {
  render(<FlowStream {...props} />);
  const word = screen.getByRole('button', { name: '知' });
  pointer(word, 'pointerdown'); act(() => jest.advanceTimersByTime(450)); pointer(word, 'pointerup');
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
  fireEvent.click(word); // Native keyboard/programmatic activation.
  expect(props.onBranch).toHaveBeenCalledTimes(1);
  pointer(word, 'pointerdown'); pointer(word, 'pointerup'); fireEvent.click(word, { detail: 1 });
  expect(props.onBranch).toHaveBeenCalledTimes(2);
});

test.each([false, true])('closing restores the prior paused=%s state', paused => {
  const view = render(<FlowStream {...props} paused={paused} reducedMotion={false} />);
  const word = screen.getByRole('button', { name: '知' });
  pointer(word, 'pointerdown');
  // The parent applies the pause while the same press is still held.
  view.rerender(<FlowStream {...props} paused reducedMotion={false} />);
  act(() => jest.advanceTimersByTime(450));
  fireEvent.pointerDown(view.container.querySelector('[data-flow-meaning-backdrop]')!);
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(props.onResume).toHaveBeenCalledTimes(paused ? 0 : 1);
});

test('keyboard and action menu open the same explanation, trap focus, and allow a canonical branch', () => {
  render(<FlowStream {...props} />);
  const word = screen.getByRole('button', { name: '知' });
  act(() => word.focus());
  fireEvent.keyDown(word, { key: 'F10', shiftKey: true });
  const close = screen.getByRole('button', { name: '关闭释义' });
  fireEvent.keyDown(close, { key: 'Tab', shiftKey: true });
  expect(screen.getByRole('button', { name: '方向' })).toHaveFocus();
  fireEvent.keyDown(document.activeElement!, { key: 'Tab' });
  expect(close).toHaveFocus();
  fireEvent.click(close);
  fireEvent.click(screen.getByRole('button', { name: '更多阅读选项' }));
  fireEvent.click(screen.getByRole('button', { name: '释义' }));
  fireEvent.click(screen.getByRole('button', { name: '方向' }));
  expect(props.onBranch).toHaveBeenCalledWith(expect.objectContaining({ pathId: 'root', frameId: frame.id,
    selection: expect.objectContaining({ surface: 'meaning', surfaceText: '方向。' }) }));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(props.onResume).not.toHaveBeenCalled();
});

test('streaming meaning retains its dialog and native word identity, and navigation closes it', () => {
  const view = render(<FlowStream {...props} />);
  fireEvent.keyDown(screen.getByRole('button', { name: '知' }), { key: 'ContextMenu' });
  const dialog = screen.getByRole('dialog'), word = screen.getByRole('button', { name: '方向' });
  act(() => word.focus());
  const next = { ...entry, frame: { ...frame, meaning: '方向。安定。', textBreaks: { meaning: [2, 3, 5, 6], reflection: [] } } };
  view.rerender(<FlowStream {...props} entries={[next]} />);
  expect(screen.getByRole('dialog')).toBe(dialog);
  expect(screen.getByRole('button', { name: '方向' })).toBe(word); expect(word).toHaveFocus();
  expect(screen.getByRole('button', { name: '安定' })).toBeEnabled();
  view.rerender(<FlowStream {...props} entries={[next]} restore={{ revision: 1, top: 0 }} />);
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(props.onResume).not.toHaveBeenCalled();
});

test('unmount cancels a held press', () => {
  const view = render(<FlowStream {...props} />);
  pointer(screen.getByRole('button', { name: '知' }), 'pointerdown');
  view.unmount();
  const before = props.onRead.mock.calls.length;
  act(() => jest.advanceTimersByTime(1000));
  expect(props.onRead).toHaveBeenCalledTimes(before);
});

test.each([false, true])('meaning opened from a swipe restores the original paused=%s state', paused => {
  const view = render(<FlowStream {...props} paused={paused} reducedMotion={false} />);
  const word = screen.getByRole('button', { name: '知' });
  // Model a short swipe independently of how long React takes to render in CI.
  pointer(word, 'pointerdown', 300, 300, 0);
  view.rerender(<FlowStream {...props} paused reducedMotion={false} />);
  pointer(word, 'pointermove', 220, 302, 16); pointer(word, 'pointerup', 220, 302, 20);
  expect(screen.getByRole('dialog', { name: '阅读选项' })).toBeInTheDocument();
  act(() => jest.advanceTimersByTime(500));
  expect(screen.queryByRole('dialog', { name: /释义/ })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '释义' }));
  expect(screen.getByRole('dialog', { name: '大学 · 经一章 · 释义' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '关闭释义' }));
  expect(props.onResume).toHaveBeenCalledTimes(paused ? 0 : 1);
  expect(screen.getByRole('generic', { name: '经文阅读' })).not.toHaveAttribute('inert');
});

const relation = { type: 'elaboration' as const, description: '定下所向，才谈得上辨清先后。' };
const linked = { ...entry, frame: { ...frame, ordinal: 2, knowledge: { topics: ['先后'], relation }, meaning: '' } };
const prior = { ...entry, frame: { ...frame, ordinal: 1, id: 'earlier', quote: '本末。', fullText: '本末。', meaning: '' } };

test('a checked link without a gloss is available from the menu and the original', () => {
  const view = render(<FlowStream {...props} entries={[linked]} />);
  expect(screen.queryByText(relation.description)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '更多阅读选项' }));
  fireEvent.click(screen.getByRole('button', { name: '联系' }));
  expect(screen.getByRole('dialog', { name: '大学 · 经一章 · 联系' })).toHaveTextContent(relation.description);
  expect(view.container.querySelector('[data-flow-viewport] [data-flow-relation]')).toBeNull();
  expect(screen.queryByText('释义')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /回看上句/ })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '关闭联系' }));
  const word = screen.getByRole('button', { name: '知' });
  pointer(word, 'pointerdown');
  act(() => jest.advanceTimersByTime(500));
  expect(screen.getByRole('dialog')).toHaveTextContent(relation.description);
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect(word).toHaveFocus();
  expect(props.onBranch).not.toHaveBeenCalled();
});

test('the explanation shows the reader glyphs but a copied selection retains canonical characters', () => {
  const quote = '学而时习之。';
  const original = { ...entry, frame: { ...frame, fullText: quote, quote, quoteEnd: quote.length, lexicalBreaks: [0, 1, 2, 3, 4, 5, 6] } };
  render(<FlowStream {...props} entries={[original]} />);
  fireEvent.click(screen.getByRole('button', { name: '更多阅读选项' }));
  fireEvent.click(screen.getByRole('button', { name: '释义' }));
  const part = screen.getByRole('dialog').querySelector('blockquote [data-flow-classic-part]')!;
  expect(part).toHaveTextContent('學而時習之。');
  const range = document.createRange();
  range.setStart(part.firstChild!, 2);
  range.setEnd(part.firstChild!, 4);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  const setData = jest.fn();
  fireEvent.copy(part, { clipboardData: { setData } });
  selection.removeAllRanges();
  expect(setData).toHaveBeenCalledWith('text/plain', '时习');
});

test('pending or duplicate explanations never create an extra action', () => {
  const view = render(<FlowStream {...props} entries={[{ ...linked, frame: { ...linked.frame, ready: false } }]} />);
  fireEvent.keyDown(screen.getByRole('button', { name: '知' }), { key: 'ContextMenu' });
  expect(screen.queryByRole('dialog')).toBeNull();
  view.rerender(<FlowStream {...props} entries={[{ ...linked, frame: { ...linked.frame, reflection: relation.description } }]} />);
  fireEvent.keyDown(screen.getByRole('button', { name: '知' }), { key: 'ContextMenu' });
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('revisiting the previous reading focuses the existing text, keeps the path paused, and does not branch', () => {
  const combined = { ...linked, frame: { ...linked.frame, meaning: '方向。', provenance: 'curated' as const } };
  const view = render(<FlowStream {...props} entries={[prior, combined]} reducedMotion={false} paused={false} />);
  const original = view.container.querySelector('[data-flow-heading]');
  fireEvent.keyDown(screen.getByRole('button', { name: '知' }), { key: 'ContextMenu' });
  expect(screen.getByRole('dialog', { name: /释义与联系/ })).toHaveTextContent(relation.description);
  expect(screen.getByRole('button', { name: '方向' })).toBeEnabled();
  fireEvent.click(screen.getByRole('button', { name: /回看上句/ }));
  expect(original).toHaveFocus();
  expect(props.onRead).toHaveBeenLastCalledWith(prior);
  expect(props.onResume).not.toHaveBeenCalled();
  expect(props.onBranch).not.toHaveBeenCalled();
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('two quotations mark their cited words only, and copying across the mark keeps the original edition', () => {
  const cited = { ...frame, quote: '学而时习之。', fullText: '学而时习之。', quoteEnd: 6,
    knowledge: { topics: ['学习'], relation: { ...relation, description: '从“知止”到「时习」，再问怎样练习。' } } };
  const previous = { frame, revisit: jest.fn() };
  const view = render(<MeaningPopover frame={cited} previous={previous} onClose={jest.fn()}>{null}</MeaningPopover>);
  const panel = screen.getByRole('dialog');
  const quote = panel.querySelector('blockquote')!;
  expect(quote.querySelector('[data-flow-evidence]')).toHaveTextContent('時習');
  expect(panel.querySelector('button [data-flow-evidence]')).toHaveTextContent('知止');
  expect(quote.textContent).toBe('學而時習之。');
  const parts = quote.querySelectorAll('[data-flow-classic-part]');
  const range = document.createRange();
  range.setStart(parts[0]!.firstChild!, 1);
  range.setEnd(parts[2]!.firstChild!, 1);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  const setData = jest.fn();
  fireEvent.copy(parts[1]!, { clipboardData: { setData } });
  selection.removeAllRanges();
  expect(setData).toHaveBeenCalledWith('text/plain', '而时习之');
  const twice = { ...cited, quote: '时习时习。', fullText: '时习时习。', quoteEnd: 5 };
  view.rerender(<MeaningPopover frame={twice} previous={previous} onClose={jest.fn()}>{null}</MeaningPopover>);
  expect(panel.querySelector('blockquote [data-flow-evidence]')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /回看上句/ }));
  expect(previous.revisit).toHaveBeenCalledTimes(1);
});

test('the tapped occurrence distinguishes repeated phrases in a verified pronunciation note', () => {
  const quote = '知者乐水，知者乐。';
  const previous = { frame: { ...frame, quote, fullText: quote, quoteEnd: quote.length },
    word: '乐', selected: { start: 7, end: 8 }, revisit: jest.fn() };
  const joys = { ...frame, knowledge: { topics: [], relation, sense: '“知者乐”的“乐”读 lè。' } };
  render(<MeaningPopover frame={joys} previous={previous} onClose={jest.fn()}>{null}</MeaningPopover>);
  const marked = screen.getByRole('dialog').querySelector('button [data-flow-evidence]');
  expect(marked).toHaveTextContent('知者樂');
  expect(marked?.previousSibling).toHaveTextContent('知者樂水，');
  expect(marked?.nextSibling).toHaveTextContent('。');
});
