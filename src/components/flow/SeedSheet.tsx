'use client';

import { useEffect, useRef } from 'react';
import { ArrowRight } from 'lucide-react';
import styles from './flow.module.css';
import { FlowWaiting } from './FlowWaiting';
import { useFlowDialog } from './useFlowDialog';

const THOUGHT_LIMIT = 120;

type Props = { returnFocus?: HTMLElement | null; excerpt?: string; open: boolean; value: string; busy: boolean; continuing?: boolean; waitingForHead?: boolean; error: string; onChange: (value: string) => void; onSubmit: () => void; onClose: () => void; onCancel: () => void };

export function SeedSheet({ returnFocus, excerpt, open, value, busy, continuing = false, waitingForHead = busy, error, onChange, onSubmit, onClose, onCancel }: Props) {
  const dialogRef = useFlowDialog(onClose, open, 'textarea', returnFocus);
  const errorRef = useRef<HTMLParagraphElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const wasBusyRef = useRef(false);
  useEffect(() => {
    if (open && error) errorRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [open, error]);
  useEffect(() => {
    if (open && busy) cancelRef.current?.focus();
    else if (open && wasBusyRef.current) dialogRef.current?.querySelector<HTMLTextAreaElement>('textarea')?.focus();
    wasBusyRef.current = open && busy;
  }, [open, busy, dialogRef]);
  if (!open) return null;
  const canSubmit = !busy && (!continuing || !!value.trim());
  return (
    <div className={styles.sheetBackdrop} role="presentation" onPointerDown={event => { if (event.target === event.currentTarget) onClose(); }}>
      <section ref={dialogRef} className={styles.seedSheet} role="dialog" aria-modal="true" aria-labelledby="flow-seed-title">
        <h2 id="flow-seed-title">{continuing ? '添一念' : '带着一念进入经典'}</h2>
        {continuing && excerpt ? <p id="flow-seed-context" className={styles.seedExcerpt} lang="zh-Hant">{excerpt}</p>
          : <p id="flow-seed-context" className={styles.muted}>{continuing ? '与眼前的经文相连，也可以带来新的方向。' : '可以写，也可以留空，从精选经文开始。'}</p>}
        <label className={styles.srOnly} htmlFor="flow-seed-input">此刻的一念</label>
        <textarea id="flow-seed-input" value={value} maxLength={THOUGHT_LIMIT} disabled={busy}
          aria-describedby={error ? 'flow-seed-error' : 'flow-seed-context'}
          onChange={event => onChange(event.target.value)}
          onKeyDown={event => {
            if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey) || event.nativeEvent.isComposing ||
              event.keyCode === 229 || event.repeat || !canSubmit) return;
            event.preventDefault();
            onSubmit();
          }} placeholder="此刻，你在想什么？" />
        <div className={styles.seedMeta}>
          <span>⌘ / Ctrl + Enter 继续</span>
          <span>{value.length} / {THOUGHT_LIMIT}</span>
        </div>
        {error && <p ref={errorRef} id="flow-seed-error" className={styles.seedError} role="alert">{error}</p>}
        {busy && <FlowWaiting busy={waitingForHead} onCancel={onCancel} cancelRef={cancelRef} />}
        <div className={styles.sheetActions}>
          <button className={styles.textButton} type="button" onClick={onClose}>返回阅读</button>
          <button className={styles.primaryButton} type="button" disabled={!canSubmit} onClick={onSubmit}>
            {busy ? '正在展开' : continuing ? '沿此念继续' : '开始阅读'}
            {!busy && <ArrowRight size={18} strokeWidth={1.5} aria-hidden="true" />}
          </button>
        </div>
      </section>
    </div>
  );
}
