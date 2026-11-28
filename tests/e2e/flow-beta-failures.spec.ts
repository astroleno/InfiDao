import { createHash } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import type { FlowChain, FlowEvent, FlowFrame, FlowRequest } from '@/lib/flow/contracts';

const budgetMessage = '新的联系暂到额度上限，已读经文仍可回看。';
const relationMessage = '这次还没找到合适的接续。可以留在原句，或换个词试试。';
const draft = '这段解读还未核验';
const reviewed = '这里所说的是分辨事物的本末。';

function frame(id: string, quote: string, reflection = ''): FlowFrame {
  return { id, ordinal: 1, sourceId: `fixture-${id}`, corpusVersion: 'fixture-v1',
    textHash: createHash('sha256').update(quote).digest('hex'), quote, quoteStart: 0, quoteEnd: quote.length,
    fullText: quote, source: '大学', chapterLabel: '经一章', meaning: '', reflection, reflectionSpans: [],
    anchors: [], provenance: 'model', ready: true };
}

const rootFrame = frame('root', '知止而后有定，定而后能静，静而后能安，安而后能虑，虑而后能得。',
  '先分辨哪里需要停下来，心里才有可以持守的方向。能够静下来之后，才有余地考虑行动的先后。');
const childFrame = frame('child', '物有本末，事有终始。', reviewed);
const rootChain: FlowChain = { chainId: 'root-chain', version: 'fixture-v1', seed: '', seedOrigin: 'example',
  focus: '', parentChainId: null, entry: null, frames: [rootFrame], cursor: null, exhausted: true, kind: 'remote', graph: true };
const childChain: FlowChain = { ...rootChain, chainId: 'child-chain', parentChainId: rootChain.chainId,
  entry: { fromFrameId: rootFrame.id, anchorId: 'text:0:1', label: '知' }, frames: [childFrame] };

type Failure = 'BUDGET_REACHED' | 'RELATION_UNVERIFIED' | 'truncated' | 'rejected-after-head';

async function fixture(page: Page, failure: Failure) {
  const calls: FlowRequest[] = [], runtimeErrors: string[] = [];
  page.on('pageerror', error => runtimeErrors.push(error.message));
  await page.route('**/api/flow/session', route => route.fulfill({ json: {} }));
  await page.route('**/api/flow', async route => {
    const request = route.request().postDataJSON() as FlowRequest;
    calls.push(request);
    const requestId = request.requestId;
    const done = (chain: FlowChain): FlowEvent => ({ type: 'done', requestId, chain });
    const stream = (...events: FlowEvent[]) => route.fulfill({ contentType: 'application/x-ndjson',
      body: events.map(event => JSON.stringify(event) + '\n').join('') });
    if (request.op === 'open' && !request.chainId) return stream(done(rootChain));
    if (request.op === 'open' && request.chainId === childChain.chainId) return stream(done(childChain));
    if (request.op !== 'branch') return route.fulfill({ status: 400, json: { error: { code: 'UNEXPECTED_FIXTURE_REQUEST' } } });
    if (request.selection?.start === 1) return stream(done({ ...childChain,
      entry: { fromFrameId: rootFrame.id, anchorId: 'text:1:2', label: '止' } }));
    if (failure === 'BUDGET_REACHED') return route.fulfill({ status: 429, json: { error: { code: failure, message: budgetMessage } } });
    const rejection: FlowEvent = { type: 'error', requestId, code: 'RELATION_UNVERIFIED', message: '这条联系还需核对。' };
    if (failure === 'RELATION_UNVERIFIED') return stream(rejection);
    const head = { ...childFrame, ready: false, reflection: draft, settled: { meaning: true, reflection: false } };
    return stream({ type: 'head', requestId, chain: { ...childChain, frames: [head] } },
      ...(failure === 'rejected-after-head' ? [rejection] : []));
  });
  const response = await page.goto('/infidao');
  expect(response?.ok()).toBe(true);
  await expect(page).toHaveTitle(/六经注我/);
  const root = page.locator('[data-flow-frame="root"]');
  const next = page.locator('[data-flow-frame="child"]');
  const panel = page.locator('[data-flow-viewport]');
  const word = (start: number) => root.locator(`button[data-flow-anchor-id="text:${start}:${start + 1}"]`);
  await expect(word(0)).toBeVisible();
  await expect(page.locator('[data-phase][data-has-quote]')).toHaveCount(0);
  await panel.evaluate(node => { node.scrollTop = 32; });
  const position = () => panel.evaluate(node => ({ top: node.scrollTop, path: history.state?.flowPathId }));
  const before = await position();
  expect(before.top).toBeGreaterThan(0);
  expect(before.path).toBeTruthy();
  return { next, word, position, before, calls, runtimeErrors };
}

test.beforeEach(({}, info) => { test.skip(info.project.name !== 'mobile-chromium', '390px reader fixture'); });

test('budget notice lets readers stay at the current passage', async ({ page }, info) => {
  const view = await fixture(page, 'BUDGET_REACHED');
  await view.word(0).click();
  await expect(page.getByText(budgetMessage)).toBeInViewport();
  const dismiss = page.getByRole('button', { name: '留在已读经文' });
  await expect(dismiss).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole('button', { name: '重试' })).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('budget-390.png') });
  await dismiss.click();
  await expect(dismiss).toHaveCount(0);
  expect(await view.position()).toEqual(view.before);
  await expect(view.next).toHaveCount(0);
  expect(view.calls.map(call => call.op)).toEqual(['open', 'branch']);
  expect(view.runtimeErrors).toEqual([]);
});

test('semantic rejection keeps the original passage and allows another word', async ({ page }, info) => {
  const view = await fixture(page, 'RELATION_UNVERIFIED');
  await view.word(0).click();
  await expect(page.getByText(relationMessage)).toBeInViewport();
  const stay = page.getByRole('button', { name: '留在原句' });
  await expect(stay).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole('button', { name: '重试' })).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('relation-before-head-390.png') });
  await stay.click();
  expect(await view.position()).toEqual(view.before);
  await expect(view.next).toHaveCount(0);
  await view.word(1).click();
  await expect(view.next).toHaveAttribute('data-flow-ready', 'true');
  await expect(view.next.locator('[data-flow-heading]')).toContainText('物有本末');
  expect(view.calls.filter(call => call.op === 'branch').map(call => call.selection?.start)).toEqual([0, 1]);
  expect(view.runtimeErrors).toEqual([]);
});

for (const failure of ['truncated', 'rejected-after-head'] as const) {
  test(`${failure} preserves the verified quotation and offers completion`, async ({ page }, info) => {
    const view = await fixture(page, failure);
    await view.word(0).click();
    await expect(view.next).toHaveAttribute('data-flow-ready', 'false');
    await expect(view.next.locator('[data-flow-heading]')).toContainText('物有本末');
    await expect(view.next.locator('[data-flow-surface="reflection"]')).toHaveCount(0);
    const retry = page.getByRole('button', { name: '重试' });
    await expect(retry).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: info.outputPath(`${failure}-390.png`) });
    const atHead = await view.position();
    expect(atHead.path).not.toBe(view.before.path);
    await retry.click();
    await expect(view.next).toHaveAttribute('data-flow-ready', 'true');
    expect(await view.position()).toEqual(atHead);
    await expect(view.next).toContainText(reviewed);
    expect(view.calls.at(-1)).toMatchObject({ op: 'open', chainId: childChain.chainId });
    expect(view.runtimeErrors).toEqual([]);
  });
}
