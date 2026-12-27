'use client';

import { useId, type ReactNode } from 'react';
import type { FlowFrame } from '@/lib/flow/contracts';
import { ClassicExcerpt } from './LinkedText';
import { useFlowDialog } from './useFlowDialog';
import styles from './flow.module.css';

function connection(frame: FlowFrame) {
  const text = frame.ready && frame.knowledge?.relation?.description;
  if (typeof text !== 'string') return '';
  const clean = text.trim();
  return clean === frame.meaning?.trim() || clean === frame.reflection?.trim() ? '' : clean;
}

export function explanationLabel(frame: FlowFrame) {
  const hasGloss = !!frame.meaning?.trim();
  if (connection(frame)) return hasGloss ? '释义与联系' : '联系';
  return hasGloss ? '释义' : '';
}

// The citation in a word gloss refers to the previous quotation only.
function citedWords(note: string) {
  return Array.from(note.matchAll(/“(\p{Script=Han}{1,16})”|「(\p{Script=Han}{1,16})」/gu),
    match => (match[1] ?? match[2])!).sort((a, b) => b.length - a.length);
}

/** Keep reading and branching on the original surface. No request is needed
 * to put the checked explanation and its actual source side by side. */
export function MeaningPopover({ frame, previous, children, onClose, returnFocus }: {
  frame: FlowFrame; previous?: { frame: FlowFrame; word?: string | undefined;
    selected?: { start: number; end: number } | undefined; revisit: () => void } | undefined;
  children: ReactNode; onClose: () => void; returnFocus?: HTMLElement | null;
}) {
  const dialogRef = useFlowDialog(onClose, true, undefined, returnFocus);
  const title = useId();
  const label = explanationLabel(frame), relation = connection(frame);
  const gloss = frame.knowledge?.sense;
  const sense = previous?.word && relation && typeof gloss === 'string' && gloss.trim();
  const evidence = citedWords(relation);
  const earlier = sense ? [...citedWords(sense), ...evidence] : evidence;
  return <div className={styles.meaningBackdrop} data-flow-meaning-backdrop role="presentation"
    onPointerDown={event => { if (event.target === event.currentTarget) onClose(); }}>
    <section ref={dialogRef} className={styles.meaningPopover} role="dialog" aria-modal="true" aria-labelledby={title}>
      <header className={styles.meaningHeader}>
        <h2 id={title}>{frame.source} · {frame.chapterLabel}<span className={styles.srOnly}> · {label}</span></h2>
        <button className={styles.meaningClose} type="button" aria-label={`关闭${label}`} onClick={onClose}>
          <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="m6 6 12 12M18 6 6 18" /></svg>
        </button>
      </header>
      <div className={styles.meaningBody} data-flow-meaning-content tabIndex={0}>
        <blockquote className={styles.meaningQuote} lang="zh-Hant"><ClassicExcerpt frame={frame} evidence={evidence} /></blockquote>
        {children && <>
          <h3 className={styles.sectionLabel}>释义</h3>
          <p>{children}</p>
        </>}
        {relation && <>
          <h3 className={styles.sectionLabel}>{previous?.word ? `沿「${previous.word}」读来` : previous ? '两句之间' : '联系'}</h3>
          {sense && sense !== relation && sense !== frame.meaning && <p className={styles.meaningSense}>{sense}</p>}
          <p data-flow-relation>{relation}</p>
        </>}
        {previous && <button className={styles.previousReading} type="button" onClick={previous.revisit}>
          <span className={styles.sectionLabel}>
            <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><path d="m9 4-5 5 5 5M4 9h10a6 6 0 0 1 0 12h-2" /></svg>
            回看上句 · {previous.frame.source}
          </span>
          <ClassicExcerpt frame={previous.frame} evidence={earlier} selected={previous.selected} />
        </button>}
      </div>
    </section>
  </div>;
}
