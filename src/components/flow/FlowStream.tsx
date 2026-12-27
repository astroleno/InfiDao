'use client';

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { Play } from 'lucide-react';
import { displayClassicQuote } from '@/lib/flow-browser/classic-display';
import type { FlowSelection } from '@/lib/flow-browser/controller-host';
import { entryKey, previousReading, type StreamEntry } from '@/lib/flow-browser/continuity';
import { quoteKey } from '@/lib/flow-browser/library';
import { streamBendSettings, streamProjection, type StreamMotionVariant } from '@/lib/flow-browser/motion-profile';
import { EntranceMotion, InkMotion } from '@/lib/flow-browser/entrance-motion';
import { ScrollNoiseMotion, SettlingScrollNoiseMotion } from '@/lib/flow-browser/liquid-motion';
import { OpticalEnergy } from '@/lib/flow-browser/optical-energy';
import { ArrivalRise } from '@/lib/flow-browser/arrival-rise';
import { IdleCadence } from '@/lib/flow-browser/idle-cadence';
import { FLOW_GLYPHS_READY } from '@/lib/flow-browser/font-assets';
import { FrameBudget, readQualityOverride } from '@/lib/flow-browser/frame-budget';
import { LENS, LensMotion } from '@/lib/flow-browser/lens-motion';
import { StreamGlass, type OpticalRun } from '@/lib/flow-browser/stream-glass';
import { StreamSceneIndex } from '@/lib/flow-browser/stream-scene';
import { StreamFramePlanner } from '@/lib/flow-browser/stream-frame-plan';
import { StreamManualScroll, StreamScrollMotion } from '@/lib/flow-browser/stream-scroll-motion';
import { bendSourcePoint, bindBendInteraction, isForwardedBendClick, type BendSettings } from '@/lib/flow-browser/bend';
import type { FlowPathRecord, PersonalNote } from '@/lib/flow-browser/storage';
import { LinkedText } from './LinkedText';
import { NotesPanel } from './NotesPanel';
import { FlowMenu } from './FlowMenu';
import { PoetrySource } from './PoetrySource';
import type { FlowFrame } from '@/lib/flow/contracts';
import { explanationLabel, MeaningPopover } from './MeaningPopover';
import type { OpeningSurface } from './useLoadingHandoff';
import styles from './flow.module.css';

// Active-passage updates retain the native text subtree for every other
// passage. The same buttons keep their identity and keyboard focus.
const RetainedLinkedText = memo(LinkedText);

// A continuation can bring hundreds of buttons at once. Mount the next
// screen immediately, then spread only the unseen suffix over a few frames.
// A saved position needs all preceding layout, the anchor and enough room
// below it. A pixel-only restore can be anywhere, so it still needs the tail.
const APPEND_STEP = 4;
type StreamRestore = { revision: number; top: number; frameId?: string; entryKey?: string; source?: boolean };
function restoredPrefix(entries: StreamEntry[], restore: StreamRestore) {
  if (!restore.frameId || entries.length <= APPEND_STEP * 2) return entries.length;
  const index = entries.findIndex(entry => restore.entryKey
    ? entryKey(entry) === restore.entryKey : entry.frame.id === restore.frameId);
  return index < 0 ? entries.length : Math.min(entries.length, index + 1 + APPEND_STEP * 2);
}

function useReadingPrefix(entries: StreamEntry[], restore: StreamRestore, destination?: string) {
  const { revision } = restore;
  const [batch, setBatch] = useState(() => ({ entries, revision, count: restoredPrefix(entries, restore) }));
  let count = batch.count;
  const changed = batch.entries !== entries || batch.revision !== revision;
  if (changed) {
    const appending = batch.revision === revision && count > 0 && entries.length > count &&
      batch.entries.slice(0, count).every((old, i) => entryKey(old) === entryKey(entries[i]!));
    if (appending) count = Math.min(entries.length, count + APPEND_STEP);
    else if (batch.revision !== revision && batch.entries !== entries) count = restoredPrefix(entries, restore);
    else count = entries.length;
  }
  if (destination && count < entries.length && entries.slice(count).some(entry => entryKey(entry) === destination)) count = entries.length;
  if (changed || count !== batch.count) setBatch({ entries, revision, count });
  useEffect(() => {
    if (count >= entries.length) return;
    const handle = requestAnimationFrame(() => setBatch(current => current.entries === entries && current.revision === revision
      ? { ...current, count: Math.min(entries.length, count + APPEND_STEP) } : current));
    return () => cancelAnimationFrame(handle);
  }, [entries, revision, count]);
  return count;
}
const VISUAL_READY_TIMEOUT_MS = 1400;
const PARKED_ECHO_QUIET = .45;
const WORD_ARRIVAL_MS = 260;
const WORD_ARRIVAL_READING_EDGE = 8;

export type FlowArrivalIntent = { epoch: number; top: number; keyboardFocus: HTMLElement | null };
export type FlowArrival = { id: string; sourceKey: string; targetKey: string; label: string; kind?: 'word'; intent?: FlowArrivalIntent; inline?: boolean };
export type FlowArrivalAction = { id: string; kind: 'stop' | 'resume'; onAction: () => void } | {
  id: string; kind: 'error'; message: string; onRetry: (() => void) | undefined; onDismiss: () => void; dismissLabel: string;
};
type ArrivalTarget = { entry: StreamEntry; heading: HTMLElement; reflection: HTMLElement | null };

function visibleReadingBounds(panel: HTMLElement, fold: number) {
  const panelTop = panel.getBoundingClientRect().top;
  const viewport = window.visualViewport;
  const top = Math.max(panelTop + fold, viewport?.offsetTop ?? panelTop);
  const visibleBottom = viewport ? viewport.offsetTop + viewport.height : Infinity;
  const bottom = Math.min(visibleBottom, panelTop + panel.clientHeight - fold);
  const undockedBottom = Math.min(visibleBottom, panelTop + (panel.parentElement?.clientHeight || panel.clientHeight) - fold);
  return { top, bottom, undockedHeight: undockedBottom - top };
}

function headingReadingRect(heading: HTMLElement, undockedHeight: number) {
  const rect = heading.getBoundingClientRect();
  if (rect.height <= undockedHeight) return { top: rect.top, bottom: rect.top + rect.height };

  // A quote taller than the entire clear area can only be read in sections.
  // Use its leading lines, even when the reader has exposed only its tail.
  const lines: { top: number; bottom: number }[] = [];
  for (const word of heading.querySelectorAll<HTMLElement>('[data-flow-optic]')) {
    const box = word.getBoundingClientRect();
    if (!box.height) continue;
    const line = lines.at(-1);
    if (line && box.top < line.bottom && box.bottom > line.top) {
      line.top = Math.min(line.top, box.top);
      line.bottom = Math.max(line.bottom, box.bottom);
    } else {
      if (lines.length === 2) break;
      lines.push({ top: box.top, bottom: box.bottom });
    }
  }
  const [first, second] = lines;
  if (!first) return { top: rect.top, bottom: rect.top + rect.height };
  const last = second && second.bottom - first.top <= undockedHeight ? second : first;
  return { top: first.top, bottom: last.bottom };
}

type Props = {
  entries: StreamEntry[];
  records?: FlowPathRecord[];
  activeKey: string;
  paused: boolean;
  autoScroll?: boolean;
  reducedMotion: boolean;
  motionVariant?: StreamMotionVariant;
  motionSeed?: number;
  navigation?: Pick<ComponentProps<typeof FlowMenu>, 'libraryDisabled' | 'motionCandidate' | 'origins' | 'poetry'> & {
    onThought?: (playing: boolean, focus: HTMLElement | null) => void;
    onLibrary?: (playing: boolean) => void;
  };
  /** Comparison fixtures may start settled; reader materials never disable entry. */
  settleEntrance?: boolean;
  /** Keeps the drawn lettering still until the loading light hands off. */
  holdEntrance?: boolean;
  /** The first passage rises out of the water when the loading light hands off. */
  riseOnReveal?: boolean;
  pending: boolean;
  connecting: FlowSelection | null;
  arrival?: FlowArrival | null;
  arrivalAction?: FlowArrivalAction | undefined;
  arrivalObscured?: boolean;
  arrivalFailed?: boolean;
  waiting?: ReactNode;
  errorNotice?: ReactNode;
  restore: StreamRestore;
  canContinue: boolean;
  onContinue: () => void;
  onPrepareNext: () => void;
  onPause: () => void;
  onResume?: () => void;
  onRead: (entry: StreamEntry) => void;
  onScroll: (top: number) => void;
  onVisualReady: (surface: OpeningSurface) => void;
  firstHint?: ReactNode;
  onLearnPause?: () => void;
  hideResume?: boolean;
  onBranch: (selection: FlowSelection & { label: string }, intent?: FlowArrivalIntent) => void;
  sourceOpen: boolean;
  onToggleSource: () => void;
  onSourceBranch?: (pathId: string, frame: FlowFrame, selection: import('@/lib/flow/contracts').FlowSelection, label: string) => void;
  bookmarkKeys: Set<string>;
  onBookmark: () => void;
  notesFrameId: string | null;
  notes: PersonalNote[];
  savingNote: boolean;
  onSaveNote: (text: string) => Promise<void>;
  onDeleteNote: (id: string) => Promise<void>;
  onUndoNote: () => Promise<void>;
  onUpdateNote: (id: string, text: string) => Promise<void>;
  onKeepsake?: ((note?: PersonalNote, playing?: boolean) => void) | undefined;
};

export function FlowStream(props: Props) {
  const panelRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const glassRef = useRef<HTMLCanvasElement>(null);
  const live = useRef(props);
  live.current = props;
  const optics = useRef<() => void>(() => {});
  const measure = useRef<() => void>(() => {});
  const entrance = useRef({ pause: () => {}, resume: () => {} });
  const fastReading = useRef(false);
  const articleScene = useRef(new StreamSceneIndex<{ top: number; bottom: number; order: number; entry: StreamEntry }>());
  const previousFlow = useRef({ paused: props.paused, revision: props.restore.revision });
  const intended = useRef(false);
  const pointer = useRef<{ x: number; y: number; moved: boolean; resume: boolean; key: string } | null>(null);
  const preparedAt = useRef('');
  const continuedAt = useRef('');
  const [notesFor, setNotesFor] = useState<string | null>(null);
  const [shownArrivalId, setShownArrivalId] = useState<string | null>(null);
  const shownArrival = useRef<string | null>(null);
  const arrivalDismissed = useRef('');
  const arrivalHeadings = useRef(new Map<string, ArrivalTarget>());
  const arrivalCovered = useRef(false);
  const arrivalCheckFrame = useRef<number | null>(null);
  const arrivalConsidered = useRef('');
  const arrivalMotion = useRef<{ id: string; from: number; to: number; started: number; target: ArrivalTarget; intent: FlowArrivalIntent } | null>(null);
  const arrivalEpoch = useRef(0);
  const lastNativeTop = useRef(0);
  const branchClick = useRef<{ keyboardFocus: HTMLElement | null } | null>(null);
  const readingFold = useRef(0);
  const [scrollMotion] = useState(() => new StreamScrollMotion(props.restore.top));
  const [manualScroll] = useState(() => new StreamManualScroll());
  const noteNativeScroll = useCallback((nativeTop: number) => {
    if (nativeTop !== lastNativeTop.current) arrivalEpoch.current++;
    lastNativeTop.current = nativeTop;
  }, []);
  const canFollowWord = useCallback((intent: FlowArrivalIntent) => intent.epoch === arrivalEpoch.current &&
    !arrivalCovered.current && !live.current.arrivalFailed && live.current.paused && !document.hidden &&
    (!intent.keyboardFocus || document.activeElement === intent.keyboardFocus), []);
  const [meaningFor, setMeaningFor] = useState<string | null>(null);
  const meaningResume = useRef(false);
  const meaningPress = useRef<{ timer: number; key: string; resume: boolean; top: number; trigger: HTMLElement | null } | null>(null);
  const meaningTrigger = useRef<HTMLElement | null>(null);
  const revisitKey = useRef<string | null>(null);
  const menuResume = useRef(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPresent, setMenuPresent] = useState(false);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const menuGestureFor = useRef<string | null>(null);
  const suppressPressClick = useRef(false);
  const opticalHit = useRef<(x: number, y: number) => HTMLElement | null | undefined>(() => undefined);
  const visualAnnounced = useRef<OpeningSurface | null>(null);
  const [openingSettled, setOpeningSettled] = useState(false);
  // A glass lens forms over a long-pressed word and holds while its meaning is open.
  const lens = useRef(new LensMotion());
  const lensHeld = useRef(false);
  const cancelMeaningPress = useCallback(() => {
    if (meaningPress.current) window.clearTimeout(meaningPress.current.timer);
    meaningPress.current = null;
    if (!lensHeld.current && lens.current.active) { lens.current.release(performance.now()); optics.current(); }
  }, []);
  const dismissMeaning = useCallback(() => {
    meaningResume.current = false;
    lensHeld.current = false;
    cancelMeaningPress();
    setMeaningFor(null);
  }, [cancelMeaningPress]);
  const announceVisual = useRef((surface: OpeningSurface) => {
    const previous = visualAnnounced.current;
    if (previous === surface || previous === 'native') return;
    visualAnnounced.current = surface;
    if (surface === 'native' && live.current.riseOnReveal) setOpeningSettled(true);
    if (previous !== 'canvas' || live.current.holdEntrance) live.current.onVisualReady(surface);
    optics.current();
  });
  // Appending a batch rebuilds the entry list. Keep handlers for unchanged
  // immutable frames so earlier paragraphs retain their memoized word trees.
  const bindSelection = useMemo(() => {
    type Handler = ComponentProps<typeof LinkedText>['onSelect'];
    const handlers = new WeakMap<FlowFrame, { entry: StreamEntry; select: Handler }>();
    return (entry: StreamEntry) => {
      const cached = handlers.get(entry.frame);
      if (cached && cached.entry.pathId === entry.pathId && cached.entry.chainId === entry.chainId &&
          cached.entry.kind === entry.kind) return cached;
      const select: Handler = selection => {
        const click = branchClick.current, panel = panelRef.current;
        branchClick.current = null;
        if (panel) noteNativeScroll(panel.scrollTop);
        const intent = click && panel && !arrivalCovered.current
          ? { ...click, epoch: arrivalEpoch.current, top: scrollMotion.position(panel.scrollTop) } : null;
        intended.current = false;
        dismissMeaning();
        live.current.onRead(entry);
        const selected = { ...selection, pathId: entry.pathId };
        if (intent) live.current.onBranch(selected, intent);
        else live.current.onBranch(selected);
      };
      const bound = { entry, select };
      handlers.set(entry.frame, bound);
      return bound;
    };
  }, [dismissMeaning, noteNativeScroll, scrollMotion]);
  const rendered = useReadingPrefix(props.entries, props.restore, props.arrival?.targetKey ?? props.activeKey);
  const contentEntries = useMemo(() => props.entries.slice(0, rendered).map(bindSelection), [props.entries, rendered, bindSelection]);
  const meaningEntry = meaningFor ? contentEntries.find(({ entry }) => entryKey(entry) === meaningFor && explanationLabel(entry.frame)) : undefined;
  const previous = meaningEntry && previousReading(props.entries, meaningEntry.entry, props.records);
  const arrivalObscured = !!(props.arrivalObscured || menuOpen || menuPresent || meaningEntry);
  arrivalCovered.current = arrivalObscured;
  const visibleArrival = !arrivalObscured && props.arrival?.id === shownArrivalId ? props.arrival : null;
  const arrivalDocked = !!visibleArrival;
  const dockAction = visibleArrival && props.arrivalAction?.id === visibleArrival.id ? props.arrivalAction : null;

  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    let wantedTop = props.restore.top;
    panel.scrollTop = wantedTop;
    // Source navigation lands on the quoted occurrence in the full original.
    if (props.restore.source && props.restore.frameId) {
      const article = Array.from(panel.querySelectorAll<HTMLElement>('[data-flow-frame]'))
        .find(node => props.restore.entryKey ? node.dataset.streamKey === props.restore.entryKey : node.dataset.flowFrame === props.restore.frameId);
      const target = article?.querySelector<HTMLElement>('[data-flow-source] [data-source-quote]') || article?.querySelector<HTMLElement>('[data-flow-source]');
      if (target) {
        let top = 0, node: HTMLElement | null = target;
        while (node && node !== panel) { top += node.offsetTop; node = node.offsetParent as HTMLElement | null; }
        panel.scrollTop = wantedTop = Math.max(0, top - panel.clientHeight * .42);
      }
    // Older readers stored a nonzero offset within their own chain. A saved
    // passage also anchors offsets after a viewport or typography change.
    } else if (props.restore.frameId) {
      const article = Array.from(panel.querySelectorAll<HTMLElement>('[data-flow-frame]'))
        .find(node => props.restore.entryKey ? node.dataset.streamKey === props.restore.entryKey : node.dataset.flowFrame === props.restore.frameId);
      if (article) {
        let top = 0, node: HTMLElement | null = article;
        while (node && node !== panel) { top += node.offsetTop; node = node.offsetParent as HTMLElement | null; }
        const focus = panel.scrollTop + panel.clientHeight * .42;
        if (!props.restore.top || focus < top || focus >= top + article.offsetHeight) {
          panel.scrollTop = wantedTop = Math.max(0, top - panel.clientHeight * .25);
        }
      }
    }
    const limit = Math.max(panel.scrollTop, panel.scrollHeight - panel.clientHeight);
    arrivalEpoch.current++;
    lastNativeTop.current = panel.scrollTop;
    scrollMotion.reset(Math.max(0, Math.min(limit, wantedTop)), panel.scrollTop);
    manualScroll.reset();
    if (contentRef.current) {
      const remainder = scrollMotion.position(panel.scrollTop) - panel.scrollTop;
      contentRef.current.style.translate = remainder ? `0 ${-remainder}px` : '';
    }
    intended.current = false;
    measure.current();
  }, [props.restore, scrollMotion, manualScroll]);

  useEffect(() => { if (props.notesFrameId) setNotesFor(props.notesFrameId); }, [props.notesFrameId]);

  useEffect(() => {
    const input = (event: Event) => {
      if (event.isTrusted && (event.type !== 'pointermove' || (event as PointerEvent).buttons)) arrivalEpoch.current++;
    };
    const controller = new AbortController();
    const options = { capture: true, passive: true, signal: controller.signal };
    for (const type of ['pointerdown', 'pointermove', 'touchmove', 'wheel', 'keydown', 'focusin', 'focusout', 'contextmenu', 'visibilitychange']) {
      document.addEventListener(type, input, options);
    }
    for (const type of ['blur', 'popstate', 'pagehide']) window.addEventListener(type, input, { ...options, capture: type !== 'blur' });
    window.visualViewport?.addEventListener('scroll', input, options);
    return () => controller.abort();
  }, []);

  useEffect(() => {
    dismissMeaning();
    setMenuOpen(false);
    setMenuFor(null);
    menuGestureFor.current = null;
  }, [dismissMeaning, props.restore.revision]);

  useEffect(() => {
    if (meaningFor && !meaningEntry) dismissMeaning();
  }, [dismissMeaning, meaningEntry, meaningFor]);

  useEffect(() => {
    const cancel = () => {
      cancelMeaningPress();
      manualScroll.reset();
    };
    window.addEventListener('blur', cancel);
    document.addEventListener('visibilitychange', cancel);
    return () => {
      cancel();
      window.removeEventListener('blur', cancel);
      document.removeEventListener('visibilitychange', cancel);
    };
  }, [cancelMeaningPress, manualScroll]);

  useLayoutEffect(() => { measure.current(); }, [contentEntries, props.sourceOpen, notesFor, arrivalDocked]);

  function positionAt(target: HTMLElement, visibleY?: number) {
    const panel = panelRef.current;
    if (!panel) return;
    pause();
    const anchor = visibleY ?? panel.getBoundingClientRect().top + panel.clientHeight * .25;
    const top = Math.max(0, Math.min(panel.scrollHeight - panel.clientHeight,
      panel.scrollTop + target.getBoundingClientRect().top - anchor));
    panel.scrollTop = top;
    lastNativeTop.current = panel.scrollTop;
    scrollMotion.reset(top, panel.scrollTop);
    if (contentRef.current) contentRef.current.style.translate = `0 ${-(top - panel.scrollTop)}px`;
    manualScroll.reset();
    props.onScroll(top);
    measure.current();
    optics.current();
    target.focus({ preventScroll: true });
  }

  // Run after the dialog cleanup releases inert and restores focus. A look
  // back keeps the entire path in place and must not count as a new branch.
  useEffect(() => {
    if (meaningFor || !revisitKey.current) return;
    const target = arrivalHeadings.current.get(revisitKey.current);
    revisitKey.current = null;
    if (!target || !panelRef.current?.contains(target.heading) || document.querySelector('[aria-modal="true"]')) return;
    target.heading.tabIndex = -1;
    positionAt(target.heading);
    scrollMotion.easeBackIn();
    props.onRead(target.entry);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [meaningFor]);

  useEffect(() => {
    if (!notesFor) return;
    const handle = requestAnimationFrame(() => {
      if (document.querySelector('[aria-modal="true"]')) return;
      const target = panelRef.current?.querySelector<HTMLElement>('[data-flow-notes-target]');
      if (target) positionAt(target);
    });
    return () => cancelAnimationFrame(handle);
    // A single handoff after the menu releases focus, not after each save.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [notesFor, props.activeKey]);

  const showArrival = useCallback((id: string | null) => {
    if (shownArrival.current !== id) {
      shownArrival.current = id;
      setShownArrivalId(id);
    }
  }, []);

  const checkArrival = useCallback(() => {
    const arrival = live.current.arrival;
    const panel = panelRef.current;
    if (arrivalCovered.current || !arrival || !panel || arrivalDismissed.current === arrival.id) {
      showArrival(null);
      return;
    }
    if (arrivalMotion.current?.id === arrival.id) return;
    const target = arrivalHeadings.current.get(arrival.targetKey);
    if (!target || !panel.contains(target.heading)) {
      showArrival(null);
      return;
    }
    noteNativeScroll(panel.scrollTop);
    const { top, bottom, undockedHeight } = visibleReadingBounds(panel, readingFold.current);
    const rect = headingReadingRect(target.heading, undockedHeight);
    const height = rect.bottom - rect.top;
    const firstCheck = arrivalConsidered.current !== arrival.id;
    arrivalConsidered.current = arrival.id;
    if (firstCheck) delete target.heading.dataset.flowArrivalMode;
    const readable = height > 0 && rect.top >= top && rect.bottom <= bottom;
    const intent = arrival.kind === 'word' ? arrival.intent : undefined;
    if (firstCheck && (!readable || arrival.inline) && height > 0 && intent && canFollowWord(intent) && !document.querySelector('[aria-modal="true"]')) {
      // The visible quote narrows the resting glass edge. Plan for that band
      // and wait for the final still frame before handing it keyboard focus.
      const bounds = visibleReadingBounds(panel, Math.min(readingFold.current, WORD_ARRIVAL_READING_EDGE));
      const reading = headingReadingRect(target.heading, bounds.undockedHeight);
      const anchor = Math.min(bounds.top + (bounds.bottom - bounds.top) * .25, bounds.bottom - (reading.bottom - reading.top));
      const from = scrollMotion.position(panel.scrollTop);
      const to = Math.max(0, Math.min(panel.scrollHeight - panel.clientHeight, from + reading.top - anchor));
      const distance = to - from;
      if (Math.abs(from - intent.top) <= 24 && distance &&
          reading.top - distance >= bounds.top - .5 && reading.bottom - distance <= bounds.bottom + .5) {
        arrivalMotion.current = { id: arrival.id, from, to, started: performance.now(), target, intent };
        manualScroll.reset();
        optics.current();
        return;
      }
    }
    if (readable) {
      target.heading.dataset.flowArrivalMode = firstCheck ? 'already-readable' : 'manual';
      arrivalDismissed.current = arrival.id;
      showArrival(null);
      return;
    }
    showArrival(arrival.id);
  }, [canFollowWord, manualScroll, noteNativeScroll, scrollMotion, showArrival]);

  const scheduleArrivalCheck = useCallback(() => {
    const arrival = live.current.arrival;
    if (arrivalCovered.current || !arrival || arrival.id === arrivalDismissed.current || arrivalCheckFrame.current !== null) return;
    arrivalCheckFrame.current = requestAnimationFrame(() => {
      arrivalCheckFrame.current = null;
      checkArrival();
    });
  }, [checkArrival]);

  useLayoutEffect(() => {
    if (arrivalObscured || !props.arrival) {
      showArrival(null);
    }
    optics.current();
    scheduleArrivalCheck();
  }, [arrivalObscured, props.arrival, scheduleArrivalCheck, showArrival]);

  useLayoutEffect(() => {
    if (arrivalObscured || props.arrivalFailed) arrivalEpoch.current++;
  }, [arrivalObscured, props.arrivalFailed]);

  useLayoutEffect(() => () => {
    if (arrivalCheckFrame.current !== null) cancelAnimationFrame(arrivalCheckFrame.current);
    arrivalCheckFrame.current = null;
  }, []);

  useEffect(() => {
    const panel = panelRef.current, content = contentRef.current;
    if (!panel || !content) return;
    const headings = arrivalHeadings.current;
    let handle = 0, disposed = false;
    type Part = { element: HTMLElement; top: number; bottom: number; order: number; motion: EntranceMotion; ink: InkMotion; inkPhase: string };
    let parts: Part[] = [];
    const motions = new WeakMap<HTMLElement, EntranceMotion>();
    const inks = new WeakMap<HTMLElement, InkMotion>();
    // The native words stay mounted across focus changes and appends. Cache
    // only their identity. Font, viewport and source changes still invalidate
    // all measured geometry and typography below.
    const retainedTokens = new WeakMap<HTMLElement, { frame: FlowFrame; tokens: HTMLElement[] }>();
    type Hit = { element: HTMLElement; x: number; y: number; width: number; height: number };
    type Word = { element: HTMLElement; x: number; y: number; top: number; bottom: number; order: number;
      wordWidth: number; wordHeight: number; profile: string; count: number;
      text: string; font: string; spacing: string; color: string; quiet: boolean; part: Part | undefined;
      links: Hit[]; hits: Hit[]; inkIndex: number; progress: number[]; run: OpticalRun };
    let totalWords = 0;
    let ensureWordBand: (top: number, bottom: number) => void = () => {};
    const wordRecords = new WeakMap<HTMLElement, Word>();
    const measuredChars = new Set<string>();
    const partRecords = new Map<HTMLElement, Part>();
    const partIndex = new StreamSceneIndex<Part>(), wordIndex = new StreamSceneIndex<Word>();
    const activeParts = new Set<Part>(), workParts = new Set<Part>();
    const visibleParts: Part[] = [], visibleWords: Word[] = [];
    let previousWords = new Set<Word>(), nextWords = new Set<Word>();
    const planner = new StreamFramePlanner();
    let settledAll = false, nextWordId = 0, lettered = false;
    let entranceAdvancing = false, lensAdvancing = false;
    let passedUntil = -Infinity, frameWordsVisited = 0;
    // Local diagnostics opt in before mounting. Normal reading does not time,
    // copy or publish per-frame records, nor read back GPU results.
    const probe = (window as Window & { __INFIDAO_FLOW_RENDER_PROBE__?: (frame: Record<string, unknown>) => void }).__INFIDAO_FLOW_RENDER_PROBE__;
    const layoutProbe = { measuredWords: 0, count: 0, totalMs: 0, lastMs: 0, reason: '' };
    let drawMs = 0;
    let fastManualScroll = false;
    let pendingMeasure: 'resize' | 'font' | null = null, measuredSize = '';
    const layoutSize = () => `${content.clientWidth}:${content.clientHeight}:${panel.clientWidth}:${panel.clientHeight}`;
    let drawn: { settings: BendSettings; hits: Hit[] } | null = null;
    let width = 0;
    let glass: StreamGlass | null = null;
    let liquidNoise: ScrollNoiseMotion | undefined;
    const surfaceMotions = new Map<StreamMotionVariant, SettlingScrollNoiseMotion>();
    const energy = new OpticalEnergy();
    const rise = new ArrivalRise();
    let openingLanded = false;
    let calmGlass = false;
    let parkedGlass = false;
    let protectedQuote: Part | undefined, protectedReflection: Part | undefined;
    const cadence = new IdleCadence();
    let idleTimer = 0, fullRatePending = false, lastTop = Infinity, lensWasActive = false, lastLens = 0;
    // A device that keeps missing frames steps the material down; ?quality=0-4 pins it.
    const budget = new FrameBudget(readQualityOverride(window.location.search));
    const cachedRuns: OpticalRun[] = [], cachedHits: Hit[] = [];

    const finishPart = (part: Part) => {
      if (part.motion.offset || part.ink.phase !== 'settled') planner.invalidate('motion');
      part.motion.finish(); part.ink.finish(); part.inkPhase = 'settled';
      if (part.element.dataset.entryPhase !== 'settled') part.element.dataset.entryPhase = 'settled';
      if (part.element.dataset.inkPhase !== 'settled') part.element.dataset.inkPhase = 'settled';
      activeParts.delete(part);
    };

    const paint = (time: number, moved: boolean) => {
      frameWordsVisited = 0;
      entranceAdvancing = false;
      lensAdvancing = false;
      const height = panel.clientHeight;
      if (!height) return false;
      const nativeTop = scrollMotion.position(panel.scrollTop), activeElement = document.activeElement;
      fastManualScroll = manualScroll.sample(nativeTop, time, height);
      if (manualScroll.movedBack && !live.current.paused && !live.current.reducedMotion && !live.current.sourceOpen &&
        !arrivalCovered.current && live.current.autoScroll !== false) scrollMotion.easeBackIn();
      fastReading.current = fastManualScroll;
      // The last quality tier keeps the optics still; reading motion is unchanged.
      const quality = budget.settings;
      const staticGlass = live.current.reducedMotion || quality.static;
      const optics = glassRef.current?.dataset.optics;
      const nativeFallback = optics === 'unavailable' || optics === 'lost';
      const canvasOwnsGlyphs = !staticGlass && optics === 'ready';
      // The previous frame paid for rasterization and lazy programs; this one
      // is warm, so the loading light may hand off now.
      if (live.current.entries.length && (staticGlass || nativeFallback)) announceVisual.current('native');
      else if (lettered && canvasOwnsGlyphs && !visualAnnounced.current) announceVisual.current('canvas');
      // Behind the loading light the glass rasterizes still lettering first;
      // the ink reveal starts with the handoff instead of under the cover.
      const holdEntrance = visualAnnounced.current !== 'native' && (canvasOwnsGlyphs || !!live.current.riseOnReveal) &&
        (!visualAnnounced.current || !!live.current.holdEntrance);
      if (!rise.started && canvasOwnsGlyphs && !holdEntrance) {
        // Rise only while every visible passage is still to be inked: those
        // glyphs belong to the canvas, so no native text stands elsewhere.
        partIndex.visible(nativeTop, nativeTop + height - 24, visibleParts);
        const unwritten = visibleParts.length > 0 && visibleParts.every(part => part.ink.phase === 'waiting');
        if (live.current.riseOnReveal && visualAnnounced.current !== 'native' && unwritten && !fastManualScroll) rise.begin(time, height);
        else rise.skip();
      }
      // The optics read a position below the native one while the passage
      // rises, so water, fire and ripple answer it exactly as a scroll.
      const scrollTop = nativeTop - rise.offset(time, staticGlass || nativeFallback);
      // Read newly approached paragraphs before any entrance writes. A jump
      // moves the band directly to its destination, even during the opening rise.
      ensureWordBand(scrollTop - 70, nativeTop + height + 70);
      // Native extras (the waiting line) stay hidden until the passage lands.
      if (rise.active !== panel.hasAttribute('data-flow-rising')) panel.toggleAttribute('data-flow-rising', rise.active);
      if (!openingLanded && live.current.riseOnReveal && rise.started && !rise.active) {
        openingLanded = true;
        setOpeningSettled(true);
      }
      const variant = live.current.motionVariant || 'liquid-live';
      let stagger = 0, moving = false;
      // Recompose the glass only when its lit level visibly changes.
      const energyLevel = energy.level;
      energy.sample(scrollTop, time, live.current.reducedMotion);
      if (energy.level !== energyLevel) planner.invalidate('motion');
      moving = energy.moving || rise.active;
      const canCalm = canvasOwnsGlyphs && !holdEntrance && (!live.current.riseOnReveal || openingLanded);
      const calm = canCalm && !moved;
      if (calm !== calmGlass) { calmGlass = calm; planner.invalidate('motion'); }
      // Give the last moving frame one follow-up to paint the resting material.
      if (canCalm && moved) moving = true;
      const settleAll = !!live.current.settleEntrance || live.current.reducedMotion;
      if (settleAll && !settledAll) parts.forEach(finishPart);
      settledAll = settleAll;
      const arrival = live.current.arrival;
      const target = (calmGlass || nativeFallback) && !moved && live.current.paused && !arrivalCovered.current && arrival?.kind === 'word'
        ? headings.get(arrival.targetKey) : undefined;
      const visiblePart = (element: HTMLElement | null | undefined) => {
        const part = element ? partRecords.get(element) : undefined;
        return part && part.top < scrollTop + height && part.bottom > scrollTop ? part : undefined;
      };
      const clearQuote = visiblePart(target?.heading), clearReflection = visiblePart(target?.reflection);
      if (clearQuote !== protectedQuote || clearReflection !== protectedReflection) {
        protectedQuote = clearQuote; protectedReflection = clearReflection;
        planner.invalidate('motion');
      }
      // A jump can skip years of retained history. Remember the boundary and
      // settle a skipped paragraph only when it becomes relevant again.
      passedUntil = Math.max(passedUntil, scrollTop);
      workParts.clear();
      partIndex.visible(scrollTop, scrollTop + height - 24, visibleParts);
      for (const part of visibleParts) workParts.add(part);
      for (const part of activeParts) workParts.add(part);
      if (clearQuote) workParts.add(clearQuote);
      if (clearReflection) workParts.add(clearReflection);
      const focusedPart = activeElement instanceof Element ? partRecords.get(activeElement.closest<HTMLElement>('[data-flow-entrance]')!) : undefined;
      if (focusedPart) workParts.add(focusedPart);
      for (const part of workParts) {
        if (part.bottom < passedUntil || part === clearQuote || part === clearReflection) { finishPart(part); continue; }
        const previousOffset = Math.round(part.motion.offset * 1000), previousInk = part.ink.revision;
        if (fastManualScroll) part.ink.finish();
        if (part.element.contains(activeElement)) {
          if (part.motion.waiting) part.motion.finish();
          else part.motion.pause(time);
          part.ink.finish();
        }
        if (!holdEntrance && part.top - scrollTop < height - 24 && part.bottom > scrollTop) {
          const delay = part.motion.waiting ? stagger++ * 90 : 0;
          part.motion.begin(time, delay);
          part.ink.begin(time, delay);
        }
        const movingPart = part.motion.sample(time, width, live.current.reducedMotion);
        const advancingInk = part.ink.sample(time, live.current.reducedMotion);
        entranceAdvancing = movingPart || advancingInk || entranceAdvancing;
        if (part.element.dataset.entryPhase !== part.motion.phase) part.element.dataset.entryPhase = part.motion.phase;
        const inkPhase = part.ink.phase;
        part.inkPhase = inkPhase;
        if (part.element.dataset.inkPhase !== inkPhase) part.element.dataset.inkPhase = inkPhase;
        if (previousOffset !== Math.round(part.motion.offset * 1000) || previousInk !== part.ink.revision) planner.invalidate('motion');
        if ((!part.motion.done && !part.motion.waiting) || inkPhase === 'entering' || inkPhase === 'paused') activeParts.add(part);
        else activeParts.delete(part);
      }
      moving = moving || entranceAdvancing;
      const lensStrength = lens.current.sample(time, staticGlass);
      lensAdvancing = canvasOwnsGlyphs && lens.current.moving;
      const lensActive = lensStrength > 0;
      // Lensed words move between native text and the glass: redraw the source.
      if (lens.current.moving || lensActive !== lensWasActive) { planner.invalidate('interaction'); moving = true; }
      lensWasActive = lensActive;
      lastLens = lensStrength;
      const bend: BendSettings = { ...streamBendSettings(width, height, variant, scrollTop),
        dispersion: energy.dispersion * (calmGlass ? .8 : 1), sheen: energy.sheen, blur: energy.blur,
        ...(quality.maxDpr !== undefined ? { maxDpr: quality.maxDpr } : {}),
        ...(lensActive ? { lens: [lens.current.x / width, 1 - lens.current.y / height, LENS.radius, lensStrength] as [number, number, number, number] } : {}) };
      const wideReadingBand = calmGlass && width <= 600;
      const clearArrival = !!(clearQuote || clearReflection);
      if (calmGlass) {
        if (bend.adhesion !== undefined) bend.adhesion *= .45;
        if (bend.ripple !== undefined) bend.ripple *= .25;
      }
      if (wideReadingBand || clearArrival) {
        // Keep the existing landing band for word jumps and short screens.
        // A longer resting fold needs a more distant camera to keep prose
        // inside the gutters. Picking uses the same projection as the glass.
        const compact = height <= 600 || !!target || clearArrival;
        const edge = clearArrival ? WORD_ARRIVAL_READING_EDGE : compact ? 82 : 150;
        const zoneScale = Math.min(1, (compact ? .12 : .20) / bend.zone, edge / height / bend.zone);
        if (!compact) bend.perspective = Math.max(bend.perspective, 5 * width / height);
        bend.zone *= zoneScale;
        bend.rounding *= zoneScale;
        if (bend.flare !== undefined) bend.flare *= compact ? .04 : .03;
      }
      const zone = bend.zone * height;
      const fold = canvasOwnsGlyphs ? zone : 0;
      if (fold !== readingFold.current) {
        readingFold.current = fold;
        scheduleArrivalCheck();
      }
      let readingStill = !moving && !fastManualScroll && !lensActive;
      if (variant === 'liquid-live' || variant === 'liquid-live-before') {
        let motion = surfaceMotions.get(variant);
        if (!motion) {
          motion = new SettlingScrollNoiseMotion(live.current.motionSeed, true, variant === 'liquid-live');
          surfaceMotions.set(variant, motion);
        }
        const sample = motion.sample(scrollTop, time, staticGlass || nativeFallback || document.hidden);
        bend.noisePhase = sample.phase;
        readingStill = readingStill && !sample.settling;
        moving = sample.moving || moving;
      } else if (bend.perlin) {
        liquidNoise ??= new ScrollNoiseMotion(live.current.motionSeed);
        bend.noisePhase = liquidNoise.advance(scrollTop);
      }
      const parked = variant === 'liquid-live' && calmGlass && live.current.paused && readingStill &&
        !arrivalCovered.current && (!arrival || arrivalDismissed.current === arrival.id) &&
        visibleParts.length > 0 && visibleParts.every(part => part.motion.done && part.inkPhase === 'settled');
      if (parked !== parkedGlass) {
        parkedGlass = parked;
        // Transmission lives in the retained composite. Rebuild it once
        // when reading parks or resumes, retaining the cached glyph rasters.
        planner.invalidate('motion');
      }
      if (parkedGlass) bend.echoQuiet = PARKED_ECHO_QUIET;
      const plan = planner.frame({ scrollTop, width, height, reducedMotion: staticGlass, variant,
        surfacePhase: Math.round((bend.noisePhase ?? 0) * 1e6), focus: activeElement, canvasReady: canvasOwnsGlyphs });
      if (!plan.surfaceChanged) return moving;
      plan.fastScroll = fastManualScroll;
      if (!plan.sourceChanged && drawn) {
        const started = probe ? performance.now() : 0;
        glass?.draw(cachedRuns, width, height, staticGlass, bend, plan.fontRevision, plan);
        if (probe) drawMs += performance.now() - started;
        drawn.settings = bend;
        return moving;
      }
      const runs = cachedRuns, hits = cachedHits;
      runs.length = 0; hits.length = 0;
      // While rising, words still on screen natively stay owned by the glass;
      // treating them as offscreen would restore their native text in place.
      wordIndex.visible(scrollTop - 70, nativeTop + height + 70, visibleWords);
      frameWordsVisited = wordIndex.visited;
      nextWords.clear();
      for (const word of visibleWords) nextWords.add(word);
      for (const word of previousWords) {
        if (!nextWords.has(word)) {
          if (word.profile !== 'outside') {
            // Offscreen words stay keyboard-focusable. Native scrolling brings
            // the very same button back into the optical reading band.
            word.element.style.transform = 'none';
            word.element.style.removeProperty('transform-origin');
            word.element.style.opacity = '1';
            word.element.style.filter = 'none';
            word.element.removeAttribute('data-flow-bent');
            word.element.removeAttribute('data-flow-ink');
            word.profile = 'outside';
          }
        }
      }
      const oldWords = previousWords; previousWords = nextWords; nextWords = oldWords;
      for (const word of visibleWords) {
        const screenY = word.y - scrollTop;
        const projection = streamProjection({
          ...word, viewportWidth: width, viewportHeight: height,
          scrollTop, reducedMotion: staticGlass,
        }, variant);
        const focused = word.element.contains(activeElement);
        const clearReading = (wideReadingBand || (word.part && (word.part === clearQuote || word.part === clearReflection))) &&
          screenY >= fold && screenY <= height - fold;
        const blur = focused || word.quiet || clearReading ? 0 : projection.blur;
        const opacity = clearReading ? 1 : projection.opacity;
        const offset = word.part?.motion.offset || 0;
        // The glass draws lensed words itself, so the lens bends the word, not a copy.
        const lensed = lensActive && Math.abs(word.x - lens.current.x) < LENS.radius + word.wordWidth / 2
          && Math.abs(screenY - lens.current.y) < LENS.radius + word.wordHeight / 2;
        const folded = !staticGlass && !word.quiet && (lensed ||
          screenY - word.wordHeight * projection.scale / 2 < zone || screenY + word.wordHeight * projection.scale / 2 > height - zone);
        const progress = word.part && word.part.inkPhase !== 'settled' ? word.part.ink.progress(word.inkIndex, word.count, word.progress) : undefined;
        const inking = !staticGlass && !!progress?.some(value => value < 1);
        word.element.toggleAttribute('data-flow-bent', folded);
        word.element.toggleAttribute('data-flow-ink', inking);
        const transform = offset ? `translateX(${offset.toFixed(3)}px) ${projection.transform}` : projection.transform;
        if (!word.quiet) {
          const run = word.run;
          run.x = width / 2 + (word.x - width / 2) * projection.scale + offset;
          run.y = screenY; run.scale = projection.scale; run.folded = folded;
          run.opacity = opacity; run.blur = blur; run.fire = projection.fire;
          run.ink = inking ? progress : undefined;
          run.highlighted = focused || !!word.element.querySelector('[data-bend-hover]');
          runs.push(run);
          for (let i = 0; i < word.links.length; i++) {
            const link = word.links[i]!, hit = word.hits[i]!;
            hit.x = width / 2 + (link.x - width / 2) * projection.scale + offset;
            hit.y = screenY + (link.y - word.y) * projection.scale;
            hit.width = link.width * projection.scale; hit.height = link.height * projection.scale;
            hits.push(hit);
          }
        }
        // Invisible native glyphs retain their accessible buttons and layout;
        // only the canvas paints them. Updating their filters/transforms too
        // creates redundant paint and compositing work during fast scrolling.
        const canvasGlyph = canvasOwnsGlyphs && (folded || inking);
        const profile = canvasGlyph ? 'canvas' : `${transform}:${blur.toFixed(3)}:${opacity.toFixed(3)}`;
        if (word.profile === profile) continue;
        word.profile = profile;
        word.element.style.transformOrigin = projection.origin;
        word.element.style.transform = canvasGlyph ? 'none' : transform;
        word.element.style.opacity = canvasGlyph ? '1' : String(opacity);
        word.element.style.filter = canvasGlyph || !blur ? 'none' : `blur(${blur.toFixed(3)}px)`;
      }
      const started = probe ? performance.now() : 0;
      glass?.draw(runs, width, height, staticGlass, bend, plan.fontRevision, plan);
      if (probe) drawMs += performance.now() - started;
      if (runs.length && glassRef.current?.dataset.optics === 'ready' && !lettered) { lettered = true; moving = true; }
      drawn = { settings: bend, hits };
      return moving;
    };

    const schedule = () => {
      if (!handle && !disposed) handle = requestAnimationFrame(tick);
    };
    const tick = (time: number) => {
      const started = probe ? performance.now() : 0;
      drawMs = 0;
      handle = 0;
      const p = live.current;
      const hidden = document.hidden;
      const fullRate = fullRatePending && !hidden && !p.reducedMotion;
      const changed = budget.sample(time, fullRate);
      if (changed) planner.invalidate('restore');
      // Throttle only automatic drift. Input, reflow and word jumps still
      // paint immediately and keep native scrolling and hit testing aligned.
      const automatic = fullRate && !changed && !p.paused && p.autoScroll !== false &&
        !pendingMeasure && !arrivalMotion.current && !lens.current.moving && panel.scrollTop === lastNativeTop.current;
      if (budget.deferPaint(time, automatic)) { schedule(); return; }
      fullRatePending = false;
      if (pendingMeasure) remeasure(pendingMeasure);
      noteNativeScroll(panel.scrollTop);
      let travel = arrivalMotion.current;
      if (travel && (travel.id !== p.arrival?.id || !canFollowWord(travel.intent) || !panel.contains(travel.target.heading))) {
        travel = arrivalMotion.current = null;
        scheduleArrivalCheck();
      }
      const progress = travel ? p.reducedMotion ? 1 : Math.max(0, Math.min(1, (time - travel.started) / WORD_ARRIVAL_MS)) : 0;
      const playing = !travel && !p.paused && p.autoScroll !== false && !p.reducedMotion && !hidden && !!p.entries.length;
      const limit = Math.max(panel.scrollTop, panel.scrollHeight - panel.clientHeight);
      if (travel) scrollMotion.reset(travel.from + (travel.to - travel.from) * (1 - (1 - progress) ** 3), panel.scrollTop);
      const top = scrollMotion.frame(panel.scrollTop, time, playing, limit);
      if (playing || travel) panel.scrollTop = top;
      lastNativeTop.current = panel.scrollTop;
      // Keep native layout/scrolling, and compensate only the fraction which
      // the browser rounded away. Optical projection uses that same position.
      const remainder = scrollMotion.applied(panel.scrollTop);
      content.style.translate = remainder ? `0 ${-remainder}px` : '';
      if (travel) p.onScroll(top);
      const initial = !Number.isFinite(lastTop);
      const moved = Math.abs(top - lastTop) > 1e-3;
      lastTop = top;
      const previousOptics = glassRef.current?.dataset.optics;
      const moving = paint(time, !initial && moved);
      if (travel && progress === 1 && (!moved || p.reducedMotion)) {
        arrivalMotion.current = null;
        const { top: readingTop, bottom, undockedHeight } = visibleReadingBounds(panel, readingFold.current);
        const { heading } = travel.target;
        const rect = headingReadingRect(heading, undockedHeight);
        if (p.arrival && rect.bottom > rect.top && rect.top >= readingTop - .5 && rect.bottom <= bottom + .5) {
          heading.dataset.flowArrivalMode = 'auto';
          arrivalDismissed.current = travel.id;
          const target = headings.get(p.arrival.targetKey) || travel.target;
          p.onRead(target.entry);
          setNotesFor(null);
          heading.tabIndex = -1;
          if (!travel.intent.keyboardFocus) {
            heading.setAttribute('data-arrival-pointer-focus', '');
            heading.addEventListener('blur', () => heading.removeAttribute('data-arrival-pointer-focus'), { once: true });
          }
          heading.focus({ preventScroll: true });
          schedule();
        } else scheduleArrivalCheck();
      }
      // A restored context publishes readiness only after a successful draw.
      // Sample again so the recovered glass takes ownership and the water resumes.
      const restored = (previousOptics === 'lost' || previousOptics === 'unavailable') && glassRef.current?.dataset.optics === 'ready';
      // Only the ambient water is left once nothing else moves; let it drift
      // at a lower rate. Any input calls schedule() and restores full rate.
      cadence.note(time, moved || rise.active || entranceAdvancing || lensAdvancing || energy.moving || fastManualScroll || !!pendingMeasure);
      if (restored || arrivalMotion.current) schedule();
      else if (playing || moving) {
        const wait = cadence.delay(time);
        if (!wait) { fullRatePending = !hidden; schedule(); }
        else if (!idleTimer) idleTimer = window.setTimeout(() => { idleTimer = 0; schedule(); }, wait);
      } else if (idleTimer) {
        window.clearTimeout(idleTimer);
        idleTimer = 0;
      }
      if (probe) {
        const cpuMs = performance.now() - started;
        probe({ time, cpuMs, totalWords, visibleWords: cachedRuns.length,
          indexedWordsVisited: frameWordsVisited, activeParts: activeParts.size, visibleParts: visibleParts.length,
          scrollTop: top, nativeScrollTop: panel.scrollTop, scrollRemainder: remainder,
          autoScrollPxPerSecond: playing ? scrollMotion.pixelsPerSecond : 0,
          fastManualScroll, opticalEnergy: energy.value, idle: cadence.delay(time) > 0, moved, qualityTier: budget.tier, lens: lastLens,
          material: drawn && { calm: calmGlass, zone: drawn.settings.zone, flare: drawn.settings.flare,
            adhesion: drawn.settings.adhesion, ripple: drawn.settings.ripple, dispersion: drawn.settings.dispersion,
            echoQuiet: drawn.settings.echoQuiet },
          drawMs, sceneMs: cpuMs - drawMs, layout: { ...layoutProbe }, render: glass?.diagnostics });
      }
    };
    optics.current = schedule;
    entrance.current = {
      pause: () => { const now = performance.now(); parts.forEach(part => { part.motion.pause(now); part.ink.pause(now); }); schedule(); },
      resume: () => { const now = performance.now(); parts.forEach(part => { part.motion.resume(now); part.ink.resume(now); }); schedule(); },
    };
    const remeasure = (reason = 'content') => {
      const started = probe ? performance.now() : 0;
      pendingMeasure = null;
      // Materialize the previous layout's lazy finish boundary before content
      // moves or new paragraphs are inserted. This is layout work, not RAF work.
      partIndex.finishBefore(passedUntil, finishPart);
      passedUntil = scrollMotion.position(panel.scrollTop);
      planner.invalidate('layout');
      settledAll = false;
      width = content.clientWidth;
      // A word and its buttons share a long chain of offset parents. Read each
      // parent only once per layout pass. Offsets stay independent of the glass
      // transforms and the cache never outlives a font, width or content change.
      const offsets = new Map<HTMLElement, { x: number; y: number }>();
      const origin = { x: 0, y: 0 };
      const offsetOf = (node: HTMLElement | null): typeof origin => {
        if (!node || node === panel) return origin;
        const saved = offsets.get(node);
        if (saved) return saved;
        const parent = offsetOf(node.offsetParent as HTMLElement | null);
        const offset = { x: parent.x + node.offsetLeft, y: parent.y + node.offsetTop };
        offsets.set(node, offset);
        return offset;
      };
      const positionOf = (element: HTMLElement) => {
        const offset = offsetOf(element);
        return { x: offset.x + element.offsetWidth / 2, y: offset.y + element.offsetHeight / 2 };
      };
      parts = Array.from(content.querySelectorAll<HTMLElement>('[data-flow-entrance]')).map((element, order) => {
        let motion = motions.get(element);
        if (!motion) {
          motion = new EntranceMotion(Number(element.dataset.entryOrder) % 2 ? 1 : -1);
          motions.set(element, motion);
        }
        let ink = inks.get(element);
        if (!ink) { ink = new InkMotion(); inks.set(element, ink); }
        const { y } = positionOf(element);
        const part = partRecords.get(element) ?? { element, top: 0, bottom: 0, order, motion, ink, inkPhase: ink.phase };
        part.top = y - element.offsetHeight / 2; part.bottom = y + element.offsetHeight / 2; part.order = order;
        return part;
      });
      partRecords.clear(); activeParts.clear();
      for (const part of parts) partRecords.set(part.element, part);
      partIndex.setLayout(parts);
      // Keep the entire accessible text and its ink state. Only geometry and
      // hit targets are lazy. The source drawer has no entrance of its own.
      const groups = new Map<Part, { tokens: HTMLElement[]; order: number; words?: Word[] }>();
      const entriesByKey = new Map(live.current.entries.map(entry => [entryKey(entry), entry]));
      totalWords = 0;
      for (const part of parts) {
        const frame = entriesByKey.get(part.element.parentElement?.dataset.streamKey ?? '')?.frame;
        const cached = retainedTokens.get(part.element);
        let tokens: HTMLElement[];
        if (cached && cached.frame === frame) {
          tokens = cached.tokens;
        } else {
          tokens = Array.from(part.element.querySelectorAll<HTMLElement>('[data-flow-optic]'));
          part.ink.sync(tokens.map(token => token.textContent).join(''));
          if (frame) retainedTokens.set(part.element, { frame, tokens });
          else retainedTokens.delete(part.element);
        }
        groups.set(part, { tokens, order: totalWords });
        totalWords += tokens.length;
        part.inkPhase = part.ink.phase;
      }
      const source = live.current.sourceOpen
        ? Array.from(content.querySelectorAll<HTMLElement>('[data-flow-source] [data-flow-optic]')) : [];
      const typography = new Map<Part, Pick<Word, 'font' | 'spacing' | 'color'>>();
      const measureWord = (element: HTMLElement, order: number, part?: Part) => {
        const { x, y } = positionOf(element);
        let face = part && typography.get(part);
        if (!face) {
          const style = getComputedStyle(element);
          face = { font: `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`,
            spacing: style.letterSpacing === 'normal' ? '0px' : style.letterSpacing, color: style.color };
          if (part) typography.set(part, face);
        }
        const text = element.textContent || '';
        const chars = Array.from(text);
        for (const char of chars) measuredChars.add(char);
        const previous = wordRecords.get(element);
        const run = previous?.run ?? { id: ++nextWordId, text: '', font: '', spacing: '', color: '', x, y, scale: 1 };
        const links = Array.from(element.querySelectorAll<HTMLElement>('button')).map(button => ({
          element: button, ...positionOf(button), width: button.offsetWidth, height: button.offsetHeight,
        }));
        const word: Word = Object.assign(previous ?? {}, { element, x, y, top: y, bottom: y, order,
          wordWidth: element.offsetWidth, profile: '', count: chars.length,
          wordHeight: element.offsetHeight, inkIndex: 0,
          text, ...face, quiet: element.dataset.flowOptic === 'quiet',
          links, hits: links.map(link => ({ ...link })), run, progress: previous?.progress ?? [], part });
        Object.assign(run, { text, font: word.font, spacing: word.spacing, color: word.color, width: word.wordWidth,
          rowId: Math.round(y * 2), surface: word.part?.element.dataset.flowEntrance as OpticalRun['surface'] || 'fullText' });
        wordRecords.set(element, word);
        return word;
      };
      const sourceWords = source.map((token, i) => measureWord(token, totalWords + i));
      totalWords += source.length;
      let low = Infinity, high = -Infinity;
      ensureWordBand = (top, bottom) => {
        if (top >= low && bottom <= high) return;
        // Keep enough runway for several fast wheel events. Overlapping
        // paragraphs and reverse scrolling reuse the same measured words.
        const margin = Math.max(160, (bottom - top) * .6);
        low = top - margin; high = bottom + margin;
        const band: Word[] = [];
        for (const part of partIndex.visible(low, high)) {
          const group = groups.get(part)!;
          if (!group.words) {
            let inkIndex = 0;
            group.words = group.tokens.map((token, i) => {
              const word = measureWord(token, group.order + i, part);
              word.inkIndex = inkIndex;
              inkIndex += word.count;
              return word;
            });
          }
          band.push(...group.words);
        }
        wordIndex.setLayout(band.concat(sourceWords));
        if (probe) layoutProbe.measuredWords = band.length + sourceWords.length;
      };
      const top = scrollMotion.position(panel.scrollTop);
      ensureWordBand(top - 70, top + panel.clientHeight + 70);
      for (const part of parts) {
        if (part.element.dataset.entryPhase !== part.motion.phase) part.element.dataset.entryPhase = part.motion.phase;
        if (part.element.dataset.inkPhase !== part.inkPhase) part.element.dataset.inkPhase = part.inkPhase;
        if ((!part.motion.done && !part.motion.waiting) || part.inkPhase === 'entering' || part.inkPhase === 'paused') activeParts.add(part);
      }
      headings.clear();
      articleScene.current.setLayout(Array.from(content.querySelectorAll<HTMLElement>('[data-flow-frame]')).flatMap((element, order) => {
        const key = element.dataset.streamKey!;
        const entry = entriesByKey.get(key);
        if (!entry) return [];
        const heading = element.querySelector<HTMLElement>('[data-flow-heading]');
        if (heading) headings.set(key, { entry, heading, reflection: element.querySelector('[data-flow-entrance="reflection"]') });
        const { y } = positionOf(element);
        return [{ top: y - element.offsetHeight / 2, bottom: y + element.offsetHeight / 2, order, entry }];
      }));
      width = panel.clientWidth;
      measuredSize = layoutSize();
      if (probe) {
        layoutProbe.count++; layoutProbe.lastMs = performance.now() - started;
        layoutProbe.totalMs += layoutProbe.lastMs; layoutProbe.reason = reason;
      }
      schedule();
      scheduleArrivalCheck();
    };
    measure.current = remeasure;
    // Font and size notifications can describe the same layout in one frame.
    // Keep content/restoration measurement synchronous, and fold notifications
    // into the next paint without repeating the full history traversal.
    const resize = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => {
      if (layoutSize() !== measuredSize) { pendingMeasure ??= 'resize'; schedule(); }
    }) : null;
    resize?.observe(content);
    resize?.observe(panel);
    const fontChanged = () => { planner.invalidate('font'); pendingMeasure = 'font'; schedule(); };
    // Most new ranges are for passages that haven't been mounted yet.
    // Refresh earlier fallback glyphs even if the same family name remains.
    const glyphsReady = (event: Event) => {
      const chars = (event as CustomEvent<string>).detail;
      if (typeof chars !== 'string') return;
      // Previously measured text may still be cached after a branch change.
      if (Array.from(chars).some(char => measuredChars.has(char))) fontChanged();
    };
    document.addEventListener(FLOW_GLYPHS_READY, glyphsReady);
    document.fonts?.addEventListener('loadingdone', fontChanged);
    window.visualViewport?.addEventListener('resize', scheduleArrivalCheck);
    window.visualViewport?.addEventListener('scroll', scheduleArrivalCheck);
    // Verified FontFaces are loaded before document.fonts.add(), so adding a
    // late ancestor's face need not emit loadingdone or change line geometry.
    // The installed family list is the typography contract used by native text.
    let classicFamily = document.documentElement.style.getPropertyValue('--flow-classic-family');
    const fontStyles = new MutationObserver(() => {
      const next = document.documentElement.style.getPropertyValue('--flow-classic-family');
      if (next !== classicFamily) { classicFamily = next; fontChanged(); }
    });
    fontStyles.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });
    const onFocus = () => { entrance.current.pause(); };
    const onVisibilityChange = () => {
      // A hidden tab may not get even one frame before it becomes visible again.
      fullRatePending = false;
      schedule();
    };
    panel.addEventListener('focusin', onFocus);
    panel.addEventListener('focusout', schedule);
    document.addEventListener('visibilitychange', onVisibilityChange);
    if (glassRef.current) glass = new StreamGlass(glassRef.current, () => {
      const optics = glassRef.current?.dataset.optics;
      if (live.current.entries.length && (optics === 'unavailable' || optics === 'lost')) announceVisual.current('native');
      planner.invalidate('restore'); schedule();
    }, !!probe);
    const targetAt = (clientX: number, clientY: number) => {
      if (!drawn || live.current.reducedMotion || glassRef.current?.dataset.optics !== 'ready') return undefined;
      const rect = panel.getBoundingClientRect(), shape = drawn.settings;
      if (!rect.width || !rect.height) return undefined;
      const x = (clientX - rect.left) * shape.width / rect.width;
      const y = (clientY - rect.top) * shape.height / rect.height;
      if (y > shape.zone * shape.height && y < (1 - shape.zone) * shape.height) return undefined;
      const point = bendSourcePoint(x, y, shape);
      if (!point.alpha) return null;
      const hit = drawn.hits.find(hit => hit.element.isConnected &&
        Math.abs(point.x - hit.x) <= hit.width / 2 && Math.abs(point.y - hit.y) <= hit.height / 2);
      return hit?.element || null;
    };
    opticalHit.current = targetAt;
    const unbindBend = bindBendInteraction(panel, targetAt, () => { planner.invalidate('interaction'); schedule(); });
    remeasure('mount');
    return () => {
      disposed = true;
      cancelAnimationFrame(handle);
      window.clearTimeout(idleTimer);
      resize?.disconnect();
      fontStyles.disconnect();
      document.removeEventListener(FLOW_GLYPHS_READY, glyphsReady);
      document.fonts?.removeEventListener('loadingdone', fontChanged);
      window.visualViewport?.removeEventListener('resize', scheduleArrivalCheck);
      window.visualViewport?.removeEventListener('scroll', scheduleArrivalCheck);
      panel.removeEventListener('focusin', onFocus);
      panel.removeEventListener('focusout', schedule);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      glass?.destroy();
      unbindBend();
      content.style.translate = '';
      opticalHit.current = () => undefined;
      headings.clear();
      for (const element of content.querySelectorAll<HTMLElement>('[data-flow-optic]')) {
        for (const name of ['transform', 'transform-origin', 'filter', 'opacity', 'visibility']) element.style.removeProperty(name);
        element.removeAttribute('data-flow-bent');
        element.removeAttribute('data-flow-ink');
      }
      optics.current = () => {};
      measure.current = () => {};
      entrance.current = { pause: () => {}, resume: () => {} };
    };
  }, [canFollowWord, noteNativeScroll, scheduleArrivalCheck, scrollMotion, manualScroll]);

  useEffect(() => {
    if (previousFlow.current.paused !== props.paused) {
      // Restoring a saved paused reading position is not a user interruption.
      if (props.paused && previousFlow.current.revision === props.restore.revision) entrance.current.pause();
      else entrance.current.resume();
    }
    previousFlow.current = { paused: props.paused, revision: props.restore.revision };
    optics.current();
  }, [props.paused, props.reducedMotion, props.restore.revision, props.motionVariant, props.holdEntrance]);
  const count = props.entries.length;
  useEffect(() => {
    if (!count || visualAnnounced.current) return undefined;
    const optics = glassRef.current?.dataset.optics;
    if (props.reducedMotion || optics === 'reduced' || optics === 'unavailable' || optics === 'lost') {
      announceVisual.current('native');
      return undefined;
    }
    // Never hold the reader behind the loading light if the glass stalls.
    const timer = window.setTimeout(() => { if (!visualAnnounced.current) announceVisual.current('native'); }, VISUAL_READY_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [count, props.reducedMotion]);

  const pause = () => {
    intended.current = false;
    manualScroll.reset();
    entrance.current.pause();
    if (panelRef.current) props.onScroll(scrollMotion.position(panelRef.current.scrollTop));
    props.onPause();
  };
  const pauseForReading = () => {
    // Only a deliberate pause teaches pace. Opening a menu, pressing a word
    // or focusing a control also freezes the stream, but is not a reread.
    if (!props.reducedMotion && props.autoScroll !== false) scrollMotion.easeBackIn();
    pause();
    if (props.firstHint) props.onLearnPause?.();
  };
  const showMeaning = (entry: StreamEntry, resume = !props.paused && !props.reducedMotion, trigger: HTMLElement | null = null) => {
    if (!explanationLabel(entry.frame)) return;
    if (lens.current.active) { lensHeld.current = true; lens.current.hold(); }
    cancelMeaningPress();
    if (meaningFor === entryKey(entry)) return;
    meaningResume.current = resume;
    meaningTrigger.current = trigger;
    pause();
    props.onRead(entry);
    setMeaningFor(entryKey(entry));
  };
  const resumeReading = () => {
    const current = live.current;
    if (!current.onResume || current.reducedMotion) return;
    intended.current = true;
    entrance.current.resume();
    current.onResume();
  };
  const closeMeaning = () => {
    const resume = meaningResume.current;
    dismissMeaning();
    if (resume) resumeReading();
  };
  const meaningAt = (target: EventTarget | null) => {
    const article = target instanceof Element ? target.closest('[data-flow-heading]')?.closest<HTMLElement>('[data-stream-key]') : null;
    return article ? props.entries.find(entry => entryKey(entry) === article.dataset.streamKey && explanationLabel(entry.frame)) : undefined;
  };
  const resumeFromInput = (target: EventTarget | null) => {
    cancelMeaningPress();
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed && (panelRef.current?.contains(selection.anchorNode) || panelRef.current?.contains(selection.focusNode))) return;
    if (target instanceof Element && target.closest('textarea, input, select, [contenteditable="true"]')) return;
    if (panelRef.current) manualScroll.input(scrollMotion.position(panelRef.current.scrollTop), performance.now());
    intended.current = true;
    if (!props.onResume) { entrance.current.pause(); props.onPause(); return; }
    if (props.reducedMotion) return;
    entrance.current.resume();
    props.onResume();
  };
  function onScroll() {
    const panel = panelRef.current;
    if (!panel) return;
    const forward = panel.scrollTop > lastNativeTop.current;
    noteNativeScroll(panel.scrollTop);
    if (meaningPress.current && Math.abs(scrollMotion.position(panel.scrollTop) - meaningPress.current.top) > 6) cancelMeaningPress();
    optics.current();
    const top = scrollMotion.position(panel.scrollTop);
    props.onScroll(top);
    if (arrivalMotion.current) return;
    scheduleArrivalCheck();
    const edge = top + panel.clientHeight * .38;
    const entry = articleScene.current.atOrBefore(edge)?.entry;
    const focused = document.activeElement;
    const editing = focused instanceof Element && panel.contains(focused) && focused.matches('textarea, input');
    if (entry && entryKey(entry) !== props.activeKey && !editing && !props.sourceOpen && !notesFor && !menuOpen && !meaningFor) props.onRead(entry);
    if ((!intended.current && props.paused) || editing || props.pending || !props.canContinue) return;
    if (rendered < props.entries.length) return;
    const tail = articleScene.current.last;
    if (!tail) return;
    const cursor = props.entries.at(-1);
    const key = cursor ? entryKey(cursor) : '';
    const gap = tail.bottom - top - panel.clientHeight * .82;
    // Someone actively scrolling reaches the last line much sooner than
    // the automatic drift. Keep the same one-request limit per cursor.
    const rushing = forward && intended.current && fastReading.current;
    const prepareDistance = rushing ? 2 : intended.current ? 1 : .6;
    if (gap < panel.clientHeight * prepareDistance && preparedAt.current !== key) {
      preparedAt.current = key;
      props.onPrepareNext();
    }
    if (gap < (rushing ? Math.max(32, panel.clientHeight * .65) : 32) && continuedAt.current !== key) {
      continuedAt.current = key;
      intended.current = false;
      props.onContinue();
    }
  }

  const waitingKey = props.connecting
    ? props.entries.find(item => item.frame.id === props.connecting?.frameId && (!props.connecting.pathId || item.pathId === props.connecting.pathId))
    : props.entries.at(-1);
  const menuEntry = props.entries.find(entry => entryKey(entry) === (menuFor || props.activeKey)) || props.entries[0];
  const menuCurrent = !!menuEntry && entryKey(menuEntry) === props.activeKey;

  const { onThought, onLibrary, ...menuOptions } = props.navigation || {};
  const unobstructed = (!props.riseOnReveal || openingSettled) && !menuPresent && !meaningEntry && !notesFor && !visibleArrival;
  const showResume = unobstructed && props.paused && !props.reducedMotion && props.autoScroll !== false && props.onResume &&
    menuEntry && !props.hideResume && !props.holdEntrance && !props.sourceOpen && !props.arrivalObscured &&
    !props.waiting && !props.pending && !props.errorNotice && !props.arrivalFailed;
  return <section className={styles.stream} aria-label="连续经文流" data-flow-stream data-motion-variant={props.motionVariant || 'liquid-live'} data-paused={props.paused} data-pending={props.pending}
    onClickCapture={event => {
      const button = event.target instanceof Element ? event.target.closest<HTMLElement>('button') : null;
      const panel = panelRef.current;
      const quote = button?.closest('[data-flow-frame]')?.querySelector<HTMLElement>('[data-flow-heading]');
      const stable = !!panel && panel.scrollTop === lastNativeTop.current && !panel.hasAttribute('data-flow-rising') &&
        quote?.dataset.inkPhase === 'settled' && quote.dataset.entryPhase === 'settled';
      branchClick.current = button && stable && (event.nativeEvent.isTrusted || isForwardedBendClick(event.nativeEvent))
        ? { keyboardFocus: event.detail === 0 && button === document.activeElement ? button : null } : null;
    }}
    onKeyDownCapture={event => { if (event.target instanceof HTMLElement) event.target.removeAttribute('data-arrival-pointer-focus'); }}
    data-arrival-docked={arrivalDocked || undefined}>
    <canvas ref={glassRef} className={styles.streamGlass} data-flow-glass aria-hidden="true" />
    <div ref={panelRef} className={styles.streamViewport} tabIndex={0} aria-label="经文阅读" data-flow-viewport
      aria-description={`${props.reducedMotion ? '上下滑动阅读。' : props.onResume ? '点空白或按空格停驻，再点或再按继续。滚轮、上下滑动或翻页键继续流动。' : ''}向左滑动打开阅读选项。长按经文或按 Shift+F10 查看释义。`}
      onWheel={event => { if (!event.ctrlKey && event.deltaY) resumeFromInput(event.target); }}
      onTouchMove={event => {
        if (event.touches.length !== 1) return;
        const start = pointer.current, touch = event.touches[0];
        if (!touch) return;
        if (start && Math.abs(touch.clientX - start.x) > 6 && Math.abs(touch.clientX - start.x) > Math.abs(touch.clientY - start.y) * 1.4) return;
        resumeFromInput(event.target);
      }}
      onPointerDown={event => {
        if (event.button !== 0 || event.isPrimary === false) return;
        cancelMeaningPress();
        suppressPressClick.current = false;
        if (event.target instanceof Element && event.target.closest('textarea, input, select, [contenteditable="true"]')) {
          pointer.current = null;
          pause();
          return;
        }
        const hit = opticalHit.current(event.clientX, event.clientY);
        const target = hit === undefined ? event.target : hit;
        const article = target instanceof Element ? target.closest<HTMLElement>('[data-stream-key]') : null;
        const resume = !props.paused && !props.reducedMotion;
        pointer.current = { x: event.clientX, y: event.clientY, moved: false, resume, key: article?.dataset.streamKey || props.activeKey };
        const entry = meaningAt(target);
        if (entry) {
          const timer = window.setTimeout(() => {
            const press = meaningPress.current;
            if (!press || pointer.current?.moved) return;
            const latest = live.current.entries.find(entry => entryKey(entry) === press.key);
            if (!latest) return;
            suppressPressClick.current = true;
            showMeaning(latest, press.resume, press.trigger);
          }, 450);
          const trigger = target instanceof Element ? target.closest<HTMLElement>('button') : null;
          meaningPress.current = { timer, key: entryKey(entry), resume, trigger, top: scrollMotion.position(event.currentTarget.scrollTop) };
        }
        // A glass lens forms on the pressed word itself: a tap pulses it, a
        // long press on a passage with a meaning holds it while that is open.
        const word = target instanceof Element ? target.closest<HTMLElement>('[data-flow-optic] button') : null;
        const glassRect = glassRef.current?.getBoundingClientRect(), wordRect = word?.getBoundingClientRect();
        if (glassRect && wordRect && !props.reducedMotion) {
          lensHeld.current = false;
          lens.current.press(wordRect.left + wordRect.width / 2 - glassRect.left, wordRect.top + wordRect.height / 2 - glassRect.top, performance.now());
          optics.current();
        }
        pause();
      }}
      onPointerMove={event => {
        if (pointer.current && Math.hypot(event.clientX - pointer.current.x, event.clientY - pointer.current.y) > 6) {
          const dx = event.clientX - pointer.current.x, dy = event.clientY - pointer.current.y;
          if (Math.abs(dy) > Math.abs(dx) * 1.4 && panelRef.current) manualScroll.input(scrollMotion.position(panelRef.current.scrollTop), performance.now());
          pointer.current.moved = true;
          cancelMeaningPress();
        }
      }}
      onPointerUp={cancelMeaningPress}
      onPointerLeave={cancelMeaningPress}
      onPointerCancel={() => { cancelMeaningPress(); pointer.current = null; suppressPressClick.current = false; }}
      onClickCapture={event => {
        // Touch browsers may dispatch the click after pointerup. Keep this
        // press consumed until its click or the next pointer sequence; native
        // keyboard activation has detail 0 and remains available.
        if ((suppressPressClick.current || pointer.current?.moved) && event.detail !== 0) {
          event.preventDefault(); event.stopPropagation(); pointer.current = null;
        }
        suppressPressClick.current = false;
      }}
      onContextMenu={event => {
        const entry = meaningAt(event.target);
        if (entry) { event.preventDefault(); showMeaning(entry, meaningPress.current?.resume ?? (!props.paused && !props.reducedMotion)); }
      }}
      onClick={event => {
        const start = pointer.current;
        pointer.current = null;
        if (start?.moved || !(event.target instanceof Element) || event.target.closest('button, a, input, textarea, select, [contenteditable="true"]')) return;
        // Pointer-down freezes the optical layer. Decide from the state before that press.
        const blank = !event.target.closest('[data-flow-heading], [data-flow-surface], [data-flow-source]') && !notesFor && !props.sourceOpen;
        const wasPlaying = start?.resume ?? !props.paused;
        if (blank && !wasPlaying && props.onResume && !props.reducedMotion && props.autoScroll !== false && !window.getSelection()?.toString()) {
          resumeReading();
        } else if (blank && wasPlaying) pauseForReading();
        else pause();
      }}
      onScroll={onScroll}
      onKeyDown={event => {
        if ((event.key === 'F10' && event.shiftKey) || event.key === 'ContextMenu') {
          const entry = meaningAt(event.target);
          if (entry) { event.preventDefault(); event.stopPropagation(); showMeaning(entry); return; }
        }
        if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
        if (event.key === ' ' && event.target === event.currentTarget && !props.reducedMotion && props.autoScroll !== false && props.onResume) {
          event.preventDefault();
          if (event.repeat) return;
          if (props.paused) resumeReading();
          else pauseForReading();
          return;
        }
        const editing = event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable="true"]');
        const activating = event.key === ' ' && event.target instanceof Element && event.target.closest('button, a');
        if (!editing && !activating && ['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'End', 'Home', ' '].includes(event.key)) resumeFromInput(event.target);
        else pause();
      }}>
      <div ref={contentRef} className={styles.streamContent}>
        {contentEntries.map(({ entry, select }, entryIndex) => {
          const key = entryKey(entry), item = entry.frame, current = key === props.activeKey;
          const connecting = props.connecting?.frameId === item.id &&
            (!props.connecting.pathId || props.connecting.pathId === entry.pathId) ? props.connecting : null;
          return <article key={key} data-flow-frame={item.id} data-flow-path={entry.pathId} data-stream-key={key} data-flow-ready={item.ready !== false}
            className={styles.streamNode} aria-label={`${item.source} · ${item.chapterLabel}`}>
            {item.work && <p className={styles.sectionLabel}>{item.work.title} · {item.work.dynasty} · {item.work.author}</p>}
            <blockquote className={styles.streamQuote} data-flow-heading data-flow-entrance="quote"
              data-entry-order={entryIndex * 3} data-entry-side={entryIndex % 2 ? 'right' : 'left'}>
              <RetainedLinkedText optical frame={item} surface="quote" onSelect={select} connecting={connecting} />
            </blockquote>
            {(item.ready !== false || item.settled?.reflection) && item.reflection && <div className={styles.streamReflection} data-flow-surface="reflection"
              aria-label="此刻回响" data-flow-entrance="reflection" data-entry-order={entryIndex * 3 + (item.meaning ? 2 : 1)}
              data-entry-side={(entryIndex + (item.meaning ? 0 : 1)) % 2 ? 'right' : 'left'}>
              <p><RetainedLinkedText optical frame={item} surface="reflection" onSelect={select} connecting={connecting} /></p>
            </div>}
            {current && props.sourceOpen && <div className={styles.streamSourceText} data-flow-source>
              {item.work && props.onSourceBranch ? <PoetrySource frame={item} onSelect={(frame, selection, label) => props.onSourceBranch!(entry.pathId, frame, selection, label)} /> : <>
              <p className={styles.sectionLabel}>{item.source} · {item.chapterLabel} · 完整原文</p>
              <p className={styles.fullSource}><RetainedLinkedText optical frame={item} surface="fullText" onSelect={select} connecting={connecting} /></p>
              {entry.kind === 'remote' && <p className={styles.streamProvenance}>{item.provenance === 'curated'
                ? '原文来自六经资料库。释义与回响经编辑整理，供参照。'
                : '原文来自六经资料库，释义与回响由 AI 生成，供参照。'}</p>}
              </>}
            </div>}
            {current && (notesFor === key || notesFor === item.id) && <NotesPanel key={key} draftKey={JSON.stringify([entry.chainId, item.id])}
              notes={props.notes} saving={props.savingNote} onSave={props.onSaveNote} onDelete={props.onDeleteNote}
              onUndo={props.onUndoNote} onUpdate={props.onUpdateNote} onKeepsake={props.onKeepsake} />}
            {waitingKey && key === entryKey(waitingKey) && props.waiting && !dockAction && <div className={styles.streamWaiting}>{props.waiting}</div>}
          </article>;
        })}
        <div className={styles.streamEnd}>
          {rendered === props.entries.length && props.canContinue && <button className={styles.textButton} type="button" disabled={props.pending} onClick={() => {
            props.onPause(); intended.current = false; props.onContinue();
          }}>沿此意继续</button>}
        </div>
      </div>
    </div>
    {unobstructed && !showResume && props.firstHint}
    {showResume && <div className={styles.resumeReading}>
      <span>{menuEntry.frame.source} · {menuEntry.frame.chapterLabel}</span>
      <button type="button" className={styles.textButton} onClick={() => {
        panelRef.current?.focus({ preventScroll: true });
        resumeReading();
      }}><Play size={14} aria-hidden="true" />继续流动</button>
    </div>}
    {!visibleArrival && props.errorNotice}
    {visibleArrival && <div className={styles.branchArrival} data-flow-arrival>
      <span role="status">{dockAction?.kind === 'error' ? <>补全未完成<span className={styles.srOnly}>。{dockAction.message}</span></>
        : <>{visibleArrival.label}{dockAction?.kind === 'stop' ? ' · 补全中' : ''}</>}</span>
      <button type="button" className={styles.textButton} onClick={() => {
        const target = arrivalHeadings.current.get(visibleArrival.targetKey);
        const panel = panelRef.current;
        if (!target || !panel?.contains(target.heading)) return;
        const { top, bottom } = visibleReadingBounds(panel, readingFold.current);
        const { entry, heading } = target;
        heading.dataset.flowArrivalMode = 'manual';
        arrivalDismissed.current = visibleArrival.id;
        showArrival(null);
        props.onRead(entry); setNotesFor(null);
        heading.tabIndex = -1;
        positionAt(heading, bottom > top ? top + (bottom - top) * .25 : undefined);
      }}>去读</button>
      {dockAction?.kind === 'error' ? <>
        {dockAction.onRetry && <button type="button" className={styles.textButton} onClick={dockAction.onRetry}>重试</button>}
        <button type="button" className={styles.textButton} onClick={() => {
          arrivalDismissed.current = visibleArrival.id;
          showArrival(null);
          dockAction.onDismiss();
          panelRef.current?.focus({ preventScroll: true });
        }}>{dockAction.dismissLabel}</button>
      </> : dockAction && <button type="button" className={styles.textButton} onClick={dockAction.onAction}
        aria-label={dockAction.kind === 'stop' ? '停止补全' : undefined}>{dockAction.kind === 'stop' ? '停止' : '继续补全'}</button>}
    </div>}
    <FlowMenu {...menuOptions}
      {...(onThought && { onThought: () => onThought(menuResume.current, panelRef.current) })}
      {...(onLibrary && { onLibrary: () => onLibrary(menuResume.current) })}
      onDismiss={() => { if (menuResume.current) resumeReading(); }}
      gestureSurface={panelRef} onPresenceChange={setMenuPresent} onGestureStart={target => {
      cancelMeaningPress();
      if (menuOpen) return;
      const start = target && panelRef.current?.contains(target) ? pointer.current : null;
      menuResume.current = start?.resume ?? (!props.paused && !props.reducedMotion);
      const key = start?.key || target?.closest<HTMLElement>('[data-stream-key]')?.dataset.streamKey || props.activeKey;
      menuGestureFor.current = key;
      setMenuFor(key);
      const entry = props.entries.find(item => entryKey(item) === key);
      if (entry) props.onRead(entry);
      pause();
    }} open={menuOpen} onOpenChange={open => {
      if (open) {
        if (menuGestureFor.current) setMenuFor(menuGestureFor.current);
        else { menuResume.current = !props.paused && !props.reducedMotion; setMenuFor(props.activeKey); }
      } else { setMenuFor(null); menuGestureFor.current = null; }
      setMenuOpen(open);
    }} onOpen={() => { pause(); if (menuEntry) props.onRead(menuEntry); }} reading={menuEntry ? {
      key: entryKey(menuEntry), pathId: menuEntry.pathId, source: `${menuEntry.frame.source} · ${menuEntry.frame.chapterLabel}`,
      excerpt: displayClassicQuote(menuEntry.frame),
      onKeepsake: props.onKeepsake ? () => { props.onRead(menuEntry); props.onKeepsake?.(undefined, menuResume.current); } : undefined,
      sourceOpen: menuCurrent && props.sourceOpen, bookmarked: props.bookmarkKeys.has(quoteKey(menuEntry.frame)),
      notesOpen: menuCurrent && (notesFor === entryKey(menuEntry) || notesFor === menuEntry.frame.id), noteCount: menuCurrent ? props.notes.length : 0,
      meaningLabel: explanationLabel(menuEntry.frame),
      onMeaning: explanationLabel(menuEntry.frame) ? () => showMeaning(menuEntry, menuResume.current) : undefined,
      onSource: () => { props.onRead(menuEntry); props.onToggleSource(); },
      onBookmark: () => { props.onRead(menuEntry); props.onBookmark(); if (menuResume.current) resumeReading(); },
      onNotes: () => { props.onRead(menuEntry); setNotesFor(notesFor === entryKey(menuEntry) || notesFor === menuEntry.frame.id ? null : entryKey(menuEntry)); },
    } : undefined} />
    {meaningEntry && <MeaningPopover frame={meaningEntry.entry.frame} onClose={closeMeaning} returnFocus={meaningTrigger.current}
      previous={previous ? { frame: previous.prior.frame, word: previous.word, selected: previous.selected, revisit() {
        revisitKey.current = entryKey(previous.prior);
        setNotesFor(null);
        dismissMeaning();
      } } : undefined}>
      {meaningEntry.entry.frame.meaning && <RetainedLinkedText frame={meaningEntry.entry.frame} surface="meaning" onSelect={meaningEntry.select}
        connecting={props.connecting?.pathId && props.connecting.pathId !== meaningEntry.entry.pathId ? null : props.connecting} />}
    </MeaningPopover>}
  </section>;
}
