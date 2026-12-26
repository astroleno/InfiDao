'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import type { FlowFrame, FlowSelection as TextSelection } from '@/lib/flow/contracts';
import type { BrowserFlowBatch } from '@/lib/flow-browser/provider';
import { createBrowserController, type FlowController, type ControllerState } from '@/lib/flow-browser/controller-host';
import { observeFlowViewport } from '@/lib/flow-browser/viewport';
import { createPathId, deleteNote, listNotes, loadPath, restoreNote, saveNote, loadDraft, saveDraft, type FlowPathRecord, type PersonalNote, type ReadingSnapshot } from '@/lib/flow-browser/storage';
import { connectedRecords, entryKey, loadedContinuation, streamEntries, type StreamEntry } from '@/lib/flow-browser/continuity';
import { explanationLabel } from './MeaningPopover';
import { FlowStream, type FlowArrival, type FlowArrivalAction, type FlowArrivalIntent } from './FlowStream';
import { SeedSheet } from './SeedSheet';
import { FlowResume, FlowWaiting } from './FlowWaiting';
import { LibrarySheet } from './LibrarySheet';
import { FlowLoading } from './FlowLoading';
import { useLoadingHandoff } from './useLoadingHandoff';
import { prepareFlowFonts, type FontProgress } from '@/lib/flow-browser/fonts';
import { displayClassicQuote, displayClassicText } from '@/lib/flow-browser/classic-display';
import { readingStorage } from '@/lib/flow-browser/storage';
import { noteContext, quoteKey, snapshotFrame, type SavedTarget } from '@/lib/flow-browser/library';
import { useMotionCandidate } from '@/lib/flow-browser/motion-candidate';
import { enableFlowOverlayHistory } from '@/lib/flow-browser/overlay-history';
import type { KeepsakeSource } from '@/lib/handwriting/contracts';
import styles from './flow.module.css';
import { currentContentPacks, writeContentPreference } from '@/lib/flow-browser/content-preference';

type Selection = { pathId?: string; frameId: string; anchorId?: string; selection?: TextSelection; label: string };
const ReadingKeepsakeSheet = dynamic(() => import('./ReadingKeepsakeSheet').then(module => module.ReadingKeepsakeSheet), { ssr: false });

const { CELL, CENTER_PHASE } = require('../../../shared/flow/timeline') as { CELL: number; CENTER_PHASE: number };

function initialSnapshot(paused: boolean): ReadingSnapshot {
  return { position: CELL * CENTER_PHASE, rowOffset: 0, ambientPhase: 0, paused, sourceOpen: false, readingPositions: {}, ribbon: null, version: 1 };
}

export function FlowExperience() {
  // Tool effects register after layout, including effect replay/reconnection.
  useLayoutEffect(() => enableFlowOverlayHistory(), []);
  const motion = useMotionCandidate();
  const experienceRef = useRef<HTMLElement>(null);
  const [chain, setChain] = useState<BrowserFlowBatch | null>(null);
  const [poetryEnabled, setPoetryEnabled] = useState(false);
  const [poetryAvailable, setPoetryAvailable] = useState(false);
  const [poetryMessage, setPoetryMessage] = useState('');
  const [{ records, entries }, setStream] = useState<{ records: FlowPathRecord[]; entries: StreamEntry[] }>({ records: [], entries: [] });
  const frames = chain?.frames || [];
  const [active, setActive] = useState<FlowFrame | null>(null);
  const [paused, setPaused] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(false);
  const [loading, setLoading] = useState(true);
  const [fontProgress, setFontProgress] = useState<FontProgress>({ phase: 'manifest', loaded: 0, total: 0 });
  const [preparingQuote, setPreparingQuote] = useState('');
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState(false);
  const [flowError, setFlowError] = useState<ControllerState['error']>(null);
  const [storageWarning, setStorageWarning] = useState(false);
  const [sourceOpen, setSourceOpen] = useState(false);
  const [restorePosition, setRestorePosition] = useState<{ revision: number; top: number; frameId?: string; entryKey?: string; source?: boolean }>({ revision: 0, top: 0 });
  const [seedOpen, setSeedOpen] = useState(false);
  const [seedError, setSeedError] = useState('');
  const [seedBusy, setSeedBusy] = useState(false);
  const [seed, setSeed] = useState('');
  const [notes, setNotes] = useState<PersonalNote[]>([]);
  const [savingNote, setSavingNote] = useState(false);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [keepsakeSource, setKeepsakeSource] = useState<KeepsakeSource | null>(null);
  const keepsakePause = useRef(true);
  const keepsakeOpening = useRef(0);
  const [bookmarkKeys, setBookmarkKeys] = useState<Set<string>>(new Set());
  const [hint, setHint] = useState(false);
  const [loadingOverlayVisible, setLoadingOverlayVisible] = useState(true);
  const [connecting, setConnecting] = useState<Selection | null>(null);
  const [arrival, setArrival] = useState<FlowArrival | null>(null);
  const arrivalRevision = useRef(0);
  const [feedback, setFeedback] = useState<{ text: string; revision: number } | null>(null);
  const feedbackRevision = useRef(0);
  const [notesFrameId, setNotesFrameId] = useState<string | null>(null);
  const libraryPause = useRef(true);
  const seedPause = useRef(false);
  const seedReturn = useRef<HTMLElement | null>(null);
  const seedOrigin = useRef<string | null>(null);
  const seedOpenRef = useRef(false);
  const seedSubmitting = useRef(false);
  const submittedDraft = useRef<{ version: number; value: string } | null>(null);
  const seedTarget = useRef<{ pathId: string; frameId: string } | null>(null);
  const libraryRestored = useRef(false);
  const savingBookmark = useRef(false);
  const bookmarkVersion = useRef(0);
  const savingNoteId = useRef<{ id: string; chainId: string; frameId: string; createdAt: number } | null>(null);
  const hintDismissed = useRef(false);

  const controllerRef = useRef<FlowController | null>(null);
  const recordRef = useRef<FlowPathRecord | null>(null);
  const recordsRef = useRef<FlowPathRecord[]>([]);
  const entriesRef = useRef<StreamEntry[]>([]);
  const activeEntryRef = useRef<StreamEntry | null>(null);
  const snapshotRef = useRef<ReadingSnapshot>(initialSnapshot(false));
  const sourceOpenRef = useRef(false);
  const readingScrollRef = useRef(0);
  const draftVersionRef = useRef(0);
  const seedRequestRef = useRef(0);
  const frameRef = useRef<FlowFrame | null>(null);
  const undoNoteRef = useRef<PersonalNote | null>(null);
  const lastSelectionRef = useRef<Selection | null>(null);
  const wordArrivalSelection = useRef<Selection | null>(null);
  const wordArrivalIntent = useRef<FlowArrivalIntent | null>(null);
  const reducedRef = useRef(false);
  const pausedRef = useRef(false);

  reducedRef.current = reducedMotion;
  pausedRef.current = paused;
  recordsRef.current = records;
  entriesRef.current = entries;

  function captureSnapshot() {
    return { ...snapshotRef.current, paused: pausedRef.current, ...(frameRef.current ? { activeFrameId: frameRef.current.id } : {}),
      ...(activeEntryRef.current ? { activeEntryKey: entryKey(activeEntryRef.current) } : {}), sourceOpen: sourceOpenRef.current,
      readingPositions: { ...snapshotRef.current.readingPositions,
        reader: readingScrollRef.current, ...(frameRef.current ? { [frameRef.current.id + ':reader']: readingScrollRef.current } : {}),
        ...(activeEntryRef.current ? { [entryKey(activeEntryRef.current) + ':reader']: readingScrollRef.current } : {}) } };
  }

  function pauseReading(next = true) {
    pausedRef.current = next;
    snapshotRef.current = { ...snapshotRef.current, paused: next };
    setPaused(next);
  }

  function notify(text: string) { setFeedback({ text, revision: ++feedbackRevision.current }); }

  function dismissFirstHint() {
    if (hintDismissed.current) return;
    hintDismissed.current = true;
    setHint(false);
    void readingStorage.dismissHint();
  }

  useEffect(() => {
    setPoetryEnabled(currentContentPacks().includes('poetry'));
    const controller = new AbortController();
    if (typeof fetch !== 'function') return () => controller.abort();
    void fetch('/api/flow/content-packs', { signal: controller.signal }).then(response => response.json()).then(body => {
      const pack = Array.isArray(body?.data) && body.data.find((item: { id: string }) => item.id === 'poetry');
      if (!controller.signal.aborted) { setPoetryAvailable(!!pack?.available); if (!pack?.available) setPoetryMessage('诗词篇暂不可用，核心典籍仍可阅读。'); }
    }).catch(() => { if (!controller.signal.aborted) setPoetryMessage('暂时无法读取诗词篇状态。'); });
    return () => controller.abort();
  }, []);

  function togglePoetry() {
    wordArrivalSelection.current = null;
    controllerRef.current?.cancel(true, { discardPending: true });
    controllerRef.current?.cancelPreparation();
    pauseReading();
    const enabled = !poetryEnabled;
    const persisted = writeContentPreference(enabled);
    setPoetryEnabled(enabled);
    setPoetryMessage((enabled ? '下次接续会加入诗词；眼前阅读保留。' : '下次接续仅使用核心典籍；已读诗词保留。') + (persisted ? '' : ' 设置仅本次有效。'));
  }

  useEffect(() => {
    if (!feedback) return;
    const timer = window.setTimeout(() => setFeedback(null), 2800);
    return () => window.clearTimeout(timer);
  }, [feedback]);

  async function present(record: FlowPathRecord, context: { current: () => boolean; navigation: string }) {
    const nextRecords = await connectedRecords(record, loadPath);
    if (!context.current()) return;
    const nextEntries = streamEntries(nextRecords, entriesRef.current);
    const preserve = context.navigation === 'push' && !!record.parentPathId &&
      recordsRef.current.some(item => item.pathId === record.parentPathId);
    const previousSnapshot = captureSnapshot();
    const selection = lastSelectionRef.current;
    const target = nextEntries.find(entry => entry.pathId === record.pathId);
    const origin = record.parentEntry;
    const chosen = selection?.selection, continued = origin?.selection;
    const matchedSelection = !!(selection && selection.pathId === record.parentPathId && origin &&
      selection.frameId === origin.fromFrameId && !origin.thought && (chosen ?
        continued && chosen.start === continued.start && chosen.end === continued.end &&
          chosen.surface === continued.surface && chosen.surfaceText === continued.surfaceText &&
          chosen.textHash === continued.textHash && chosen.corpusVersion === continued.corpusVersion :
        selection.anchorId && selection.anchorId === origin.anchorId && !continued));
    const wordArrival = matchedSelection && selection === wordArrivalSelection.current;
    if (preserve && target && wordArrival) dismissFirstHint();
    setArrival(preserve && target && origin ? {
      id: String(++arrivalRevision.current), sourceKey: `${record.parentPathId}:${origin.fromFrameId}`, targetKey: entryKey(target),
      ...(wordArrival ? { kind: 'word', ...(wordArrivalIntent.current ? { intent: wordArrivalIntent.current } : {}) } : {}),
      label: matchedSelection && selection?.label ? `沿「${selection.label}」已接续` : origin.thought ? '沿这一念已接续' : '经文已接续',
    } : null);
    clearSelection();
    if (!preserve) setNotesFrameId(null);
    if (seedSubmitting.current && seedOpenRef.current && record.pathId !== seedOrigin.current) {
      seedSubmitting.current = false;
      setSeedBusy(false);
      if (submittedDraft.current?.version === draftVersionRef.current) changeDraft('');
      submittedDraft.current = null;
      seedOpenRef.current = false;
      setSeedOpen(false);
    }
    const nextChain = record.chain as BrowserFlowBatch;
    if (nextChain.contentScope?.unavailable.includes('poetry')) { setPoetryAvailable(false); setPoetryMessage('诗词篇暂不可用，本次使用核心典籍。已读诗词保留。'); }
    recordRef.current = record;
    snapshotRef.current = preserve ? previousSnapshot : record.snapshot;
    sourceOpenRef.current = snapshotRef.current.sourceOpen;
    readingScrollRef.current = snapshotRef.current.readingPositions.reader || 0;
    recordsRef.current = nextRecords;
    entriesRef.current = nextEntries;
    const wantedId = preserve ? frameRef.current?.id : record.snapshot.activeFrameId || snapshotFrame(record)?.id;
    const wantedKey = preserve && activeEntryRef.current ? entryKey(activeEntryRef.current) : record.snapshot.activeEntryKey;
    activeEntryRef.current = nextEntries.find(entry => entryKey(entry) === wantedKey) || nextEntries.find(entry => entry.frame.id === wantedId) || nextEntries[0] || null;
    frameRef.current = activeEntryRef.current?.frame || null;
    setChain(nextChain);
    setStream({ records: nextRecords, entries: nextEntries });
    setActive(frameRef.current);
    pauseReading(reducedRef.current || snapshotRef.current.paused);
    setSourceOpen(sourceOpenRef.current);
    if (!preserve) setRestorePosition(value => ({ revision: value.revision + 1, top: readingScrollRef.current,
      ...(context.navigation === 'source' ? { source: true } : {}),
      ...(wantedId ? { frameId: wantedId } : {}), ...(wantedKey ? { entryKey: wantedKey } : {}) }));
  }

  useEffect(() => {
    if (seedOpen || libraryOpen || keepsakeSource) controllerRef.current?.cancelPreparation();
    // The single stream prepares one continuation as the reader approaches its end.
    // A pause alone is not an instruction to spend calls on another direction.
  }, [seedOpen, libraryOpen, keepsakeSource]);

  useEffect(() => {
    let alive = true;
    void readingStorage.hintSeen().then(seen => {
      if (!alive || hintDismissed.current) return;
      hintDismissed.current = seen;
      setHint(!seen);
    });
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    let alive = true;
    const version = bookmarkVersion.current;
    void readingStorage.listBookmarks().then(value => {
      if (alive && bookmarkVersion.current === version) setBookmarkKeys(new Set(value.map(item => item.key)));
    });
    return () => { alive = false; };
  }, [entries]);

  useEffect(() => {
    if (!sourceOpen || !active) return;
    // Full-source typography is optional work after the reader asks for it.
    // A system serif remains readable if a supplementary face is unavailable.
    void prepareFlowFonts([{ quote: displayClassicQuote(active), fullText: displayClassicText(active.fullText) }]).catch(() => {});
  }, [sourceOpen, active]);

  useEffect(() => {
    if (experienceRef.current) return observeFlowViewport(experienceRef.current);
    return undefined;
  }, []);

  useEffect(() => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const sync = () => {
      reducedRef.current = media.matches;
      setReducedMotion(media.matches);
      if (media.matches) {
        pauseReading();
      }
    };
    sync();
    media.addEventListener?.('change', sync);
    return () => media.removeEventListener?.('change', sync);
  }, []);

  useEffect(() => {
    let alive = true;
    const controller = createBrowserController({
      capture: captureSnapshot,
      preparation(quote, progress) { if (alive) { setPreparingQuote(quote); setFontProgress(progress); } },
      initialSnapshot: (_chain, context) => initialSnapshot(reducedRef.current || seedOpenRef.current || !!context.parentSnapshot?.paused),
      async present(record, context) { if (alive) await present(record, { ...context, current: () => alive && context.current() }); },
      update(record) {
        if (!alive) return;
        recordRef.current = record;
        const nextRecords = recordsRef.current.map(item => item.pathId === record.pathId ? record : item);
        recordsRef.current = nextRecords;
        entriesRef.current = streamEntries(nextRecords, entriesRef.current);
        setChain(record.chain); setStream({ records: nextRecords, entries: entriesRef.current });
        const currentKey = activeEntryRef.current && entryKey(activeEntryRef.current);
        activeEntryRef.current = entriesRef.current.find(entry => entryKey(entry) === currentKey) || entriesRef.current.find(entry => entry.frame.id === frameRef.current?.id) || entriesRef.current[0] || null;
        frameRef.current = activeEntryRef.current?.frame || null;
        setActive(frameRef.current);
      },
      background(record) {
        if (!alive || !recordsRef.current.some(item => item.pathId === record.pathId)) return;
        const currentKey = activeEntryRef.current && entryKey(activeEntryRef.current);
        const nextRecords = recordsRef.current.map(item => item.pathId === record.pathId ? record : item);
        recordsRef.current = nextRecords;
        entriesRef.current = streamEntries(nextRecords, entriesRef.current);
        activeEntryRef.current = entriesRef.current.find(entry => entryKey(entry) === currentKey) || activeEntryRef.current;
        frameRef.current = activeEntryRef.current?.frame || null;
        setStream({ records: nextRecords, entries: entriesRef.current }); setActive(frameRef.current);
      },
      state(state) {
        if (!alive) return;
        if (state.error) wordArrivalIntent.current = null;
        setBusy(state.busy); setPending(state.pending); setFlowError(state.error);
        setLoading(!state.record && (state.pending || state.busy));
        if (state.storageWarning) setStorageWarning(true);
      },
    });
    controllerRef.current = controller;
    const draftVersion = draftVersionRef.current;
    void loadDraft().then(draft => { if (alive && draftVersion === draftVersionRef.current && draft !== null) setSeed(draft); });
    void controller.start();
    const tickMs = 2500;
    let saving = false;
    let saved: FlowPathRecord | null = null;
    let retry: { pathId: string; at: number; delay: number } | undefined;
    const checkpoint = () => {
      saving = true;
      const write = controller.checkpoint();
      // checkpoint captures a fresh record synchronously. A delivery during
      // its asynchronous write must not be marked as saved as well.
      const captured = controller.getState().record;
      const failed = () => {
        saving = false;
        if (!alive || !captured) return;
        const delay = retry?.pathId === captured.pathId ? Math.min(60_000, retry.delay * 2) : tickMs;
        retry = { pathId: captured.pathId, at: Date.now() + delay, delay };
        setStorageWarning(true);
      };
      void write.then(persisted => {
        if (persisted === false) return failed();
        saving = false;
        saved = captured;
        retry = undefined;
      }, failed);
    };
    const hide = () => controller.setVisible(false);
    const show = () => controller.setVisible(document.visibilityState !== 'hidden');
    const interval = window.setInterval(() => {
      if (saving || document.visibilityState === 'hidden') return;
      const { record, storageWarning } = controller.getState();
      if (!record) return;
      if (retry && retry.pathId !== record.pathId) retry = undefined;
      if (retry && Date.now() < retry.at) return;
      // A timer only saves the viewport. Deliveries, navigation and pagehide
      // own their writes even if the reader hasn't moved. Comparing this tiny
      // snapshot avoids cloning and rewriting every frame while parked.
      if (retry || (storageWarning && record !== saved) ||
        JSON.stringify(record.snapshot) !== JSON.stringify(captureSnapshot())) checkpoint();
    }, tickMs);
    window.addEventListener('pagehide', hide);
    window.addEventListener('pageshow', show);
    document.addEventListener('visibilitychange', show);
    return () => {
      checkpoint(); alive = false; controller.dispose(); controllerRef.current = null; recordRef.current = null;
      window.clearInterval(interval);
      window.removeEventListener('pagehide', hide);
      window.removeEventListener('pageshow', show);
      document.removeEventListener('visibilitychange', show);
    };
    // The shared controller owns requests and navigation for this mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const entry = activeEntryRef.current;
    if (!entry || !active) {
      setNotes([]);
      return;
    }
    let cancelled = false;
    listNotes(entry.chainId, active.id).then(value => { if (!cancelled) setNotes(value); });
    return () => { cancelled = true; };
  }, [chain, active]);

  async function handleBranch(selection: Selection, intent?: FlowArrivalIntent) {
    const controller = controllerRef.current;
    if (!controller) return;
    const selectedEntry = entriesRef.current.find(item => item.frame.id === selection.frameId && (!selection.pathId || selection.pathId === item.pathId));
    const previous = controller.getState();
    if (selectedEntry && intent && !previous.busy && !previous.pending && !previous.error && !sourceOpenRef.current &&
        !seedOpenRef.current && !libraryOpen && !keepsakeSource && currentContentPacks().length === 1) {
      const next = loadedContinuation(entriesRef.current, selectedEntry, selection, previous.record);
      if (next) {
        pauseReading();
        dismissFirstHint();
        clearSelection();
        setArrival({ id: String(++arrivalRevision.current), sourceKey: entryKey(selectedEntry), targetKey: entryKey(next),
          kind: 'word', inline: true, intent, label: `沿「${selection.label}」已接续` });
        return;
      }
    }
    if (selectedEntry) handleReadEntry(selectedEntry);
    pauseReading();
    setArrival(null);
    lastSelectionRef.current = selection;
    wordArrivalSelection.current = selection;
    wordArrivalIntent.current = intent || null;
    setConnecting(selection);
    const work = controller.branch(selection);
    // A repeat tap can leave the earlier operation in flight. It intervenes
    // in that arrival without starting a new delivery to follow.
    if (previous.pending && controller.getState().version === previous.version) wordArrivalIntent.current = null;
    await work;
    if (lastSelectionRef.current === selection && !controller.getState().pending) {
      wordArrivalIntent.current = null;
      setConnecting(null);
    }
  }

  function clearSelection() {
    lastSelectionRef.current = null;
    wordArrivalSelection.current = null;
    wordArrivalIntent.current = null;
    setConnecting(null);
  }

  function handleReadEntry(entry: StreamEntry) {
    if (entryKey(entry) === (activeEntryRef.current && entryKey(activeEntryRef.current))) return;
    if (entry !== entriesRef.current[0]) setHint(false);
    activeEntryRef.current = entry;
    frameRef.current = entry.frame;
    setActive(entry.frame);
    setNotes([]);
    sourceOpenRef.current = false;
    setSourceOpen(false);
  }

  // Pressing inside the stream holds it; a retry is a request to read on.
  function readOnAfterRetry() {
    if (!reducedRef.current) pauseReading(false);
    void controllerRef.current?.retry();
  }

  function continueReading() {
    clearSelection();
    setArrival(null);
    void controllerRef.current?.next();
  }

  function onToggleSource() {
    const next = !sourceOpenRef.current;
    sourceOpenRef.current = next;
    setSourceOpen(next);
    snapshotRef.current = { ...snapshotRef.current, sourceOpen: next };
  }

  async function startThought() {
    const controller = controllerRef.current;
    if (!controller || seedBusy || (seedTarget.current && !seed.trim())) return;
    const request = ++seedRequestRef.current;
    setSeedError('');
    lastSelectionRef.current = null;
    wordArrivalSelection.current = null;
    seedSubmitting.current = true;
    submittedDraft.current = { version: draftVersionRef.current, value: seed };
    setSeedBusy(true);
    if (seedTarget.current) await controller.think(seed, seedTarget.current);
    else await controller.open(seed);
    if (request !== seedRequestRef.current) return;
    seedSubmitting.current = false;
    setSeedBusy(false);
    const error = controller.getState().error;
    if (error && seedOpenRef.current) setSeedError(error.message);
    else { seedOpenRef.current = false; setSeedOpen(false); }
  }

  function openSeed(playing: boolean, focus: HTMLElement | null) {
    seedRequestRef.current++;
    seedPause.current = !playing;
    seedReturn.current = focus;
    seedOpenRef.current = true;
    seedOrigin.current = recordRef.current?.pathId || null;
    seedTarget.current = activeEntryRef.current ? { pathId: activeEntryRef.current.pathId, frameId: activeEntryRef.current.frame.id } : null;
    pauseReading();
    setSeedError(''); setSeedOpen(true);
  }
  function cancelSeed() {
    seedRequestRef.current++;
    if (seedSubmitting.current) controllerRef.current?.cancel();
    seedSubmitting.current = false;
    setSeedBusy(false);
  }
  function closeSeed() {
    seedRequestRef.current++;
    const submitted = seedSubmitting.current;
    if (submitted) controllerRef.current?.cancel();
    seedSubmitting.current = false;
    setSeedBusy(false);
    seedOpenRef.current = false;
    if (!submitted || (recordRef.current?.pathId || null) === seedOrigin.current) {
      const next = seedPause.current || reducedRef.current;
      pauseReading(next);
    }
    setSeedOpen(false);
  }

  function changeDraft(value: string) {
    draftVersionRef.current++;
    setSeed(value);
    void saveDraft(value).then(result => { if (!result.persisted) setStorageWarning(true); });
  }

  async function onSaveNote(text: string) {
    const entry = activeEntryRef.current;
    if (!entry) return;
    const { chainId, pathId, frame } = entry;
    setSavingNote(true);
    const now = Date.now();
    const previous = savingNoteId.current;
    const id = previous?.chainId === chainId && previous.frameId === frame.id ? previous.id : createPathId();
    const createdAt = previous?.id === id ? previous.createdAt : now;
    savingNoteId.current = { id, chainId, frameId: frame.id, createdAt };
    try {
      const result = await saveNote({ id, chainId, frameId: frame.id, text, createdAt, updatedAt: now, context: noteContext(frame), pathId });
      await refreshNotes(chainId, frame.id);
      if (!result.persisted) { setStorageWarning(true); throw new Error('注脚仅本次可用，请重试保存或导出。'); }
      savingNoteId.current = null;
    } finally { setSavingNote(false); }
  }

  async function onUpdateNote(id: string, text: string) {
    const result = await readingStorage.updateNote(id, text);
    if (activeEntryRef.current) await refreshNotes(activeEntryRef.current.chainId, activeEntryRef.current.frame.id);
    if (!result.persisted) { setStorageWarning(true); throw new Error('修改仅本次可用，请重试保存或导出。'); }
  }

  function openLibrary(playing: boolean) {
    libraryPause.current = !playing; libraryRestored.current = false;
    wordArrivalSelection.current = null;
    controllerRef.current?.cancel();
    pauseReading();
    void controllerRef.current?.checkpoint();
    setLibraryOpen(true);
  }
  async function openKeepsake(source: KeepsakeSource, playing = !pausedRef.current) {
    const version = ++keepsakeOpening.current;
    keepsakePause.current = libraryOpen ? libraryPause.current : !playing;
    controllerRef.current?.cancelPreparation();
    void controllerRef.current?.checkpoint();
    pauseReading();
    if (source.sourceRef.noteId && source.noteText !== undefined && /^\d+$/.test(source.sourceRef.noteRevision || '')) {
      const { noteRevision } = await import('@/lib/handwriting/reading-draft');
      const revision = await noteRevision({ updatedAt: Number(source.sourceRef.noteRevision), text: source.noteText });
      if (version !== keepsakeOpening.current) return;
      source = { ...source, sourceRef: { ...source.sourceRef, noteRevision: revision } };
    }
    setLibraryOpen(false);
    setKeepsakeSource(source);
  }
  function currentKeepsake(note?: PersonalNote, playing?: boolean) {
    const entry = activeEntryRef.current;
    if (!entry) return;
    const context = note?.context || noteContext(entry.frame);
    openKeepsake({ sourceRef: { pathId: note?.pathId || entry.pathId, frameId: note?.frameId || entry.frame.id,
      ...(note ? { noteId: note.id, noteRevision: String(note.updatedAt) } : {}) },
      quote: context.quote, sourceLabel: context.source, chapterLabel: context.chapterLabel,
      ...(note ? { noteText: note.text, date: note.createdAt } : {}) }, playing);
  }
  function closeKeepsake() {
    keepsakeOpening.current++;
    setKeepsakeSource(null);
    pauseReading(keepsakePause.current || reducedRef.current);
  }
  function closeLibrary() {
    if (!libraryRestored.current) {
      controllerRef.current?.cancel();
      const next = libraryPause.current || reducedRef.current;
      pauseReading(next);
    }
    setLibraryOpen(false);
  }
  async function openSaved(target: SavedTarget) {
    const restored = await controllerRef.current?.openSaved(target) || false;
    if (restored) {
      libraryRestored.current = true;
      setNotesFrameId(target.notes ? frameRef.current?.id || null : null);
    }
    return restored;
  }
  async function toggleBookmark() {
    const frame = frameRef.current, record = recordsRef.current.find(item => item.pathId === activeEntryRef.current?.pathId);
    if (!frame || !record || savingBookmark.current) return;
    const snapshot = captureSnapshot();
    savingBookmark.current = true;
    bookmarkVersion.current++;
    try {
      const key = quoteKey(frame), previous = await readingStorage.getBookmark(key);
      const result = previous ? await readingStorage.deleteBookmark(key) : await readingStorage.saveBookmark({ kind: 'bookmark', key, pathId: record.pathId, chainId: record.chain.chainId, frameId: frame.id, ...noteContext(frame), snapshot, createdAt: Date.now(), updatedAt: Date.now() });
      setBookmarkKeys(keys => {
        const next = new Set(keys);
        if (previous) next.delete(key);
        else next.add(key);
        return next;
      });
      if (!result.persisted) {
        setStorageWarning(true);
        notify(previous ? '取消仅本次生效，刷新后可能恢复，请稍后重试。' : '收藏仅本次可用，请稍后重试。');
      } else notify(previous ? '已取消收藏' : '已收藏');
    } catch {
      notify('收藏未成功，请重试。');
    } finally { savingBookmark.current = false; }
  }

  async function onDeleteNote(id: string) {
    const result = await deleteNote(id);
    if (result.deleted && result.previous) undoNoteRef.current = result.previous;
    if (!result.persisted) setStorageWarning(true);
    if (activeEntryRef.current) await refreshNotes(activeEntryRef.current.chainId, activeEntryRef.current.frame.id);
  }

  async function onUndoNote() {
    const note = undoNoteRef.current;
    if (!note) return;
    const result = await restoreNote(note);
    if (!result.persisted) setStorageWarning(true);
    undoNoteRef.current = null;
    if (activeEntryRef.current) await refreshNotes(activeEntryRef.current.chainId, activeEntryRef.current.frame.id);
  }

  async function refreshNotes(chainId: string, frameId: string) {
    const value = await listNotes(chainId, frameId);
    if (activeEntryRef.current?.chainId === chainId && frameRef.current?.id === frameId) setNotes(value);
  }

  const currentFrame = active || frames[0] || null;
  const loadingQuote = currentFrame ? displayClassicQuote(currentFrame) : preparingQuote;
  const handoff = useLoadingHandoff(loadingQuote, reducedMotion);
  const loadingActive = !handoff.ready && !flowError;
  // A prepared continuation can arrive during the very first rise. It
  // shouldn't take the gesture hint away before the reader sees the text.
  const atOpening = entries.length === 1 || (entries.length > 1 && activeEntryRef.current === entries[0] &&
    entries[1]!.pathId === entries[0]!.pathId && entries[1]!.frame.continuation?.fromFrameId === entries[0]!.frame.id);
  const showHint = hint && atOpening && handoff.revealed && !loadingOverlayVisible && !loading && !pending && !flowError &&
    !seedOpen && !libraryOpen && !keepsakeSource && !sourceOpen && !storageWarning && !feedback;
  const readingOrigins = records.flatMap(record => {
    const origin = record.parentEntry, parentPathId = record.parentPathId;
    return parentPathId && origin ? [{
      pathId: record.pathId,
      label: origin.thought ? `来自一念：${origin.thought}` : origin.label ? `沿「${origin.label}」而来` : '从前一段经文继续',
      onReturn: () => { pauseReading(); controllerRef.current?.returnToParent(parentPathId); },
    }] : [];
  });
  const awaitingQuote = busy || !frames.some(item => item.ready === false);
  const currentWordArrival = !busy && !connecting && arrival?.kind === 'word' &&
    arrival.targetKey === `${records.at(-1)?.pathId}:${frames[0]?.id}` ? arrival : null;
  const waitingLabel = connecting?.label || (currentWordArrival ? chain?.entry?.label : undefined);
  const canResume = flowError?.code === 'INCOMPLETE' && !pending &&
    controllerRef.current?.getState().record?.completion === 'stopped';
  const stopWaiting = () => { wordArrivalSelection.current = null; controllerRef.current?.cancel(); };
  const resumeCompletion = () => { void controllerRef.current?.retry(); };
  const showWaiting = pending && (!currentWordArrival || !awaitingQuote);
  const restartForError = flowError && ['CHAIN_EXPIRED', 'CORPUS_CHANGED', 'CONNECTION_REQUIRED', 'CONTENT_SCOPE_CHANGED'].includes(flowError.code);
  const budgetError = flowError?.code === 'BUDGET_REACHED';
  const relationError = flowError?.code === 'RELATION_UNVERIFIED';
  const incompleteQuote = frames.some(frame => frame.ready === false);
  const canRetryError = !budgetError && !(relationError && lastSelectionRef.current && !incompleteQuote);
  const errorMessage = relationError ? incompleteQuote
    ? '经文仍可阅读，这段解读还需核对。'
    : '这次还没找到合适的接续。可以留在原句，或换个词试试。'
    : flowError?.code === 'INCOMPLETE' && incompleteQuote ? '连接已中断，已到达的经文仍可阅读。' : flowError?.message;
  const retryError = () => {
    if (restartForError) {
      const selected = lastSelectionRef.current;
      if (selected?.pathId && selected.pathId !== recordRef.current?.pathId) void controllerRef.current?.branch(selected);
      else void controllerRef.current?.restart(selected || (currentFrame ? { frameId: currentFrame.id } : undefined));
    } else if (incompleteQuote) resumeCompletion();
    else readOnAfterRetry();
  };
  const dismissError = () => controllerRef.current?.dismissError();
  const dismissErrorLabel = budgetError || incompleteQuote ? '留在已读经文' : '留在原句';
  let arrivalAction: FlowArrivalAction | undefined;
  if (currentWordArrival && !seedOpen && !awaitingQuote) {
    const { id } = currentWordArrival;
    if (showWaiting || canResume) {
      arrivalAction = { id, kind: showWaiting ? 'stop' : 'resume', onAction: showWaiting ? stopWaiting : resumeCompletion };
    } else if (errorMessage) {
      arrivalAction = { id, kind: 'error', message: errorMessage,
        onRetry: canRetryError ? retryError : undefined, onDismiss: dismissError, dismissLabel: dismissErrorLabel };
    }
  }
  const errorFeedback = errorMessage && !canResume ? <div className={styles.streamError} role="status">
    <p>{errorMessage}</p>
    {canRetryError && <button className={styles.textButton} type="button" onClick={retryError}>
      {restartForError ? lastSelectionRef.current?.selection ? '沿此词重新展开' : '从原句重新展开' : '重试'}
    </button>}
    <button className={styles.textButton} type="button" onClick={dismissError}>{dismissErrorLabel}</button>
  </div> : undefined;
  // Keep the feedback within reach without moving the reader to the tail of
  // the current path. A docked arrival already provides its own recovery actions.
  const showErrorNotice = !entries.length || budgetError ||
    (relationError && (incompleteQuote || !!lastSelectionRef.current)) || (flowError?.code === 'INCOMPLETE' && incompleteQuote);
  const errorNotice = showErrorNotice && errorFeedback && !seedOpen && !libraryOpen && !keepsakeSource
    ? <div className={styles.notice}>{errorFeedback}</div> : undefined;
  return (
    <main ref={experienceRef} className={styles.experience}>
      <div className={styles.experienceContent}>
      <div className={styles.topBar}>
        <h1 className={styles.brand}>六经注我</h1>
      </div>
      <FlowStream entries={entries} records={records} activeKey={activeEntryRef.current ? entryKey(activeEntryRef.current) : ''}
        navigation={{ onThought: openSeed, onLibrary: openLibrary, libraryDisabled: !chain || loading,
          poetry: { enabled: poetryEnabled, available: poetryAvailable, onToggle: togglePoetry, message: poetryMessage },
          origins: readingOrigins,
          motionCandidate: motion.available ? { enabled: motion.variant === 'liquid-live', onToggle: motion.toggle } : undefined }}
        motionVariant={motion.variant}
        paused={paused || seedOpen || libraryOpen || !!keepsakeSource} reducedMotion={reducedMotion} pending={pending}
        connecting={connecting} arrival={arrival} arrivalAction={arrivalAction} arrivalFailed={!!flowError}
        arrivalObscured={loadingActive || loadingOverlayVisible || seedOpen || libraryOpen || !!keepsakeSource} restore={restorePosition}
        canContinue={!!chain?.cursor && !chain.exhausted && !flowError && frames.every(item => item.ready !== false)}
        onContinue={continueReading} onPrepareNext={() => controllerRef.current?.prepareNext()}
        onPause={() => pauseReading()} onResume={() => { if (!seedOpen && !libraryOpen && !reducedMotion) pauseReading(false); }}
        onRead={handleReadEntry} onVisualReady={handoff.markVisualReady} holdEntrance={!handoff.revealed} riseOnReveal
        onLearnPause={dismissFirstHint} hideResume={!!feedback || !!storageWarning}
        firstHint={showHint ? <div className={styles.firstHint}>
          <span>{reducedMotion ? '上下滑动阅读，点词接续。' : '点空白停驻，点词接续。'}{currentFrame && explanationLabel(currentFrame) && <span>长按原文看{explanationLabel(currentFrame)}。</span>}</span>
          <button type="button" className={styles.textButton} onClick={dismissFirstHint}>知道了</button>
        </div> : undefined}
        onScroll={top => { readingScrollRef.current = top; }} onBranch={(selection, intent) => void handleBranch(selection, intent)}
        errorNotice={entries.length ? errorNotice : undefined}
        waiting={!seedOpen && (showWaiting ? <FlowWaiting compact busy={awaitingQuote} label={waitingLabel} onCancel={stopWaiting} />
          : canResume ? <FlowResume onResume={currentWordArrival ? resumeCompletion : readOnAfterRetry} /> : !showErrorNotice && errorFeedback)}
        sourceOpen={sourceOpen} onToggleSource={onToggleSource} bookmarkKeys={bookmarkKeys} onBookmark={() => void toggleBookmark()}
        onSourceBranch={(pathId, frame, selection, label) => {
          pauseReading(); clearSelection(); setArrival(null);
          void controllerRef.current?.sourceBranch?.(pathId, frame, selection, label).catch(() => notify('原阅读记录暂不可用，当前经文仍在。'));
        }}
        notesFrameId={notesFrameId} notes={notes} savingNote={savingNote}
        onSaveNote={onSaveNote} onDeleteNote={onDeleteNote} onUndoNote={onUndoNote} onUpdateNote={onUpdateNote} onKeepsake={currentKeepsake} />

      <FlowLoading active={loadingActive} progress={fontProgress} quote={loadingQuote} reducedMotion={reducedMotion}
        immediate={handoff.immediate || !!flowError} onVisibilityChange={setLoadingOverlayVisible} />
      <div className={styles.readingFeedback} role="status" aria-label="收藏状态" data-visible={!!feedback}>{feedback?.text || ''}</div>
      {!entries.length && errorNotice}
      {storageWarning && <p className={styles.storageNotice} role="status">本机存储暂不可用；当前阅读仍可继续，刷新后可能无法恢复。</p>}

      <span className={styles.srOnly} aria-live="polite">{currentFrame && <>{`${currentFrame.source}，${currentFrame.chapterLabel}。`}<span lang="zh-Hant">{loadingQuote}</span></>}</span>
      </div>
      <SeedSheet open={seedOpen} returnFocus={seedReturn.current} excerpt={loadingQuote} value={seed} busy={seedBusy} continuing={!!seedTarget.current} error={seedError} onChange={changeDraft} onSubmit={() => void startThought()} onClose={closeSeed} onCancel={cancelSeed} />
      {keepsakeSource && <ReadingKeepsakeSheet source={keepsakeSource} onClose={closeKeepsake} />}
      {libraryOpen && <LibrarySheet onClose={closeLibrary} onOpen={openSaved} onKeepsake={openKeepsake}
        context={activeEntryRef.current ? { pathId: activeEntryRef.current.pathId, frameId: activeEntryRef.current.frame.id } : undefined} onChanged={() => {
        if (activeEntryRef.current) void refreshNotes(activeEntryRef.current.chainId, activeEntryRef.current.frame.id);
        const version = ++bookmarkVersion.current;
        void readingStorage.listBookmarks().then(value => {
          if (version === bookmarkVersion.current) setBookmarkKeys(new Set(value.map(item => item.key)));
        });
      }} />}
    </main>
  );
}
