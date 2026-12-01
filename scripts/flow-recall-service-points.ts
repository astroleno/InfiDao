import assert from 'node:assert/strict';
import { poetryWork } from '@/lib/content/store';
import { findFlowPassage, flowCorpus } from '@/lib/flow/candidates';
import { lexicalBreaks } from '@/lib/flow/lexemes';
import type { probe } from './probe-flow-same-poem';
import type { RecallCase } from './run-flow-recall';

type ProbePoint = Parameters<typeof probe>[0];

export async function servicePoints(cases: RecallCase[]): Promise<ProbePoint[]> {
  const selections = [['H-P01', '声'], ['H-P05', '数'], ['H-P02', '高山']] as const;
  const result: ProbePoint[] = [];
  for (const [id, marker] of selections) {
    const item = cases.find(item => item.id === id)!;
    const prior = item.previousQuotes[0]!, gold = item.gold[0]![0]!;
    assert.equal(item.previousQuotes.length, 1);
    let parent;
    if (item.relationship?.startsWith('same-work')) {
      const workId = /^poetry-([a-f0-9]{32})-/.exec(gold.sourceId)?.[1];
      assert.ok(workId);
      const work = await poetryWork(workId, gold.corpusVersion.replace(/^poetry:/, ''));
      assert.ok(work);
      const matches = work.passages.filter(range => work.text.slice(range.start, range.end).includes(prior));
      assert.equal(matches.length, 1, `Multiple possible parent passages for ${id}`);
      parent = await findFlowPassage(matches[0]!.id, gold.corpusVersion);
    } else {
      const matches = (await flowCorpus()).filter(row => row.text.includes(prior));
      assert.equal(matches.length, 1, `Multiple possible parent passages for ${id}`);
      parent = matches[0];
    }
    assert.ok(parent);
    const start = parent.text.indexOf(prior), end = start + prior.length, marked = start + prior.indexOf(marker);
    assert.ok(start >= 0 && parent.text.indexOf(prior, start + 1) < 0 && marked >= start && prior.indexOf(marker, marked - start + 1) < 0);
    const boundaries = lexicalBreaks(parent.text);
    const index = boundaries.findIndex(at => at >= marked + marker.length);
    const tokenStart = boundaries[index - 1] ?? 0, tokenEnd = boundaries[index]!;
    assert.ok(tokenStart >= start && tokenStart <= marked && tokenEnd <= end, `Noncanonical click for ${id}`);
    if (item.relationship === 'same-work-next-segment') assert.notEqual(parent.id, gold.sourceId);
    if (item.relationship === 'cross-work') assert.notEqual(parent.work?.workId, (await findFlowPassage(gold.sourceId, gold.corpusVersion))?.work?.workId);
    const evidence = [];
    for (const target of item.gold.flat()) {
      const passage = await findFlowPassage(target.sourceId, target.corpusVersion);
      assert.ok(passage && passage.textHash === target.textHash && passage.text.slice(target.start, target.end) === target.quote);
      evidence.push({ ...target, text: target.quote, source: passage.source, chapter: passage.chapter });
    }
    result.push({ id, need: item.focus, terms: item.terms, evidence, point: { sourceId: parent.id,
      corpusVersion: parent.corpusVersion, textHash: parent.textHash, source: parent.source, chapter: parent.chapter,
      text: prior, start, end, passage: parent.text, token: parent.text.slice(tokenStart, tokenEnd), tokenStart, tokenEnd } });
  }
  return result;
}
