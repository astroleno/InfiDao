import { createHash } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import type { FlowChain, FlowEvent, FlowFrame, FlowRequest } from '@/lib/flow/contracts';

// The browser uses the real reader, history and scroll controller with a gated
// protocol fixture in place of the model. The same cases run on WebKit on demand.
if (process.env.FLOW_ARRIVAL_WEBKIT === '1') test.use({ browserName: 'webkit' });
else if (process.env.FLOW_ARRIVAL_METAL === '1') test.use({ channel: 'chromium', launchOptions: {
  args: ['--use-angle=metal'], ignoreDefaultArgs: ['--use-angle=swiftshader'],
} });

const rootQuote = '知止而后有定，定而后能静。';
const childQuote = '物有本末，事有终始。';
const reflection = '先分辨哪里需要停下来，心里才有可以持守的方向。能够静下来之后，才有余地考虑行动的先后。';
const rejected = '这条联系还需核对。';

function frame(id: string, quote: string, reflection = ''): FlowFrame {
  return {
    id, ordinal: 1, sourceId: 'fixture-' + id, corpusVersion: 'fixture-v1',
    textHash: createHash('sha256').update(quote).digest('hex'),
    quote, quoteStart: 0, quoteEnd: quote.length, fullText: quote, source: '大学', chapterLabel: '经一章',
    meaning: '先确定自己所当止之处。', reflection, reflectionSpans: [], anchors: [], provenance: 'model', ready: true,
  };
}

async function reader(page: Page, { short = false, reduce = true, early = false } = {}) {
  await page.emulateMedia({ reducedMotion: reduce ? 'reduce' : 'no-preference' });
  const runtimeErrors: string[] = [];
  page.on('pageerror', error => runtimeErrors.push(error.message));
  const rootFrame = frame('arrival-root', short ? rootQuote :
    '知止而后有定，定而后能静，静而后能安，安而后能虑，虑而后能得。物有本末，事有终始。', short ? '' : reflection.repeat(7));
  const childFrame = frame('arrival-child', childQuote, reflection);
  const root: FlowChain = {
    chainId: 'arrival-root-chain', version: 'fixture-v1', seed: '', seedOrigin: 'example', focus: '',
    parentChainId: null, entry: null, frames: [rootFrame], cursor: null, exhausted: true, kind: 'remote', graph: true,
  };
  let release!: (accepted: boolean) => void;
  const responseGate = new Promise<boolean>(resolve => { release = resolve; });
  let completed!: () => void;
  const branchServed = new Promise<void>(resolve => { completed = resolve; });
  let requested!: (request: FlowRequest) => void;
  const branchRequest = new Promise<FlowRequest>(resolve => { requested = resolve; });
  await page.route('**/api/flow/session', route => route.fulfill({ json: {} }));
  await page.route('**/api/flow/content-packs', route => route.fulfill({ json: { data: [] } }));
  await page.route('**/api/flow', async route => {
    const request = route.request().postDataJSON() as FlowRequest;
    const requestId = request.requestId;
    let events: FlowEvent[];
    if (request.op === 'open') {
      events = [{ requestId, type: 'done', chain: root }];
    } else {
      requested(request);
      if (await responseGate) {
        const child: FlowChain = {
          ...root, chainId: 'arrival-child-chain', parentChainId: root.chainId,
          entry: { fromFrameId: rootFrame.id, anchorId: 'text:0:1', label: '知' },
          frames: [childFrame],
        };
        const head = { ...child, frames: [{ ...childFrame, ready: false, meaning: '', reflection: '' }] };
        events = [
          { requestId, type: 'head', chain: head },
          { requestId, type: 'progress', chain: { ...head, frames: [{ ...head.frames[0]!, meaning: childFrame.meaning, settled: { meaning: true, reflection: false } }] } },
          { requestId, type: 'frame', chain: child },
          { requestId, type: 'done', chain: child },
        ];
      } else {
        events = [{ requestId, type: 'error', code: 'RELATION_UNVERIFIED', message: rejected }];
      }
    }
    try {
      await route.fulfill({ contentType: 'application/x-ndjson', body: events.map(event => JSON.stringify(event)).join('\n') + '\n' });
    } catch (error) {
      if (!route.request().failure() && !page.isClosed()) throw error;
    } finally {
      if (request.op === 'branch') completed();
    }
  });

  const pageResponse = await page.goto(early ? '/infidao?quality=4' : '/infidao');
  expect(pageResponse?.ok()).toBe(true);
  await expect(page).toHaveTitle(/六经注我/);
  const panel = page.locator('[data-flow-viewport]');
  const rootArticle = page.locator('[data-flow-frame="arrival-root"]');
  const source = rootArticle.locator('[data-flow-heading]');
  const word = source.locator('[data-flow-anchor-id="text:0:1"]');
  const child = page.locator('[data-flow-frame="arrival-child"] [data-flow-heading]');
  const go = page.getByRole('button', { name: '去读', exact: true });
  await expect(word).toBeVisible();
  if (early) await page.clock.runFor(48);
  await expect(page.locator('[data-phase][data-has-quote][aria-hidden="false"]')).toHaveCount(0);
  if (!early) {
    // Automatic arrival requires both the letters and the entire page to
    // have landed. Tapping while either moves intentionally offers 去读.
    await expect(source).toHaveAttribute('data-ink-phase', 'settled');
    await expect(source).toHaveAttribute('data-entry-phase', 'settled');
    await expect(panel).not.toHaveAttribute('data-flow-rising', '');
    await panel.click({ position: { x: 30, y: 310 } });
    await expect(page.locator('[data-flow-stream]')).toHaveAttribute('data-paused', 'true');
  }
  const top = () => panel.evaluate(node => node.scrollTop);
  const path = () => page.evaluate(() => history.state?.flowPathId as string | undefined);
  const checkRequest = async () => {
    expect(await branchRequest).toMatchObject({ op: 'branch', fromFrameId: rootFrame.id,
      anchorId: 'text:0:1', selection: { start: 0, end: 1, textHash: rootFrame.textHash, corpusVersion: rootFrame.corpusVersion } });
  };
  const choose = async (method: 'pointer' | 'keyboard' = 'pointer') => {
    if (method === 'keyboard') {
      await word.focus();
      await page.keyboard.press('Enter');
    } else if (await page.evaluate(() => navigator.maxTouchPoints > 0)) {
      await word.tap();
    } else {
      await word.click();
    }
    await checkRequest();
  };
  const trackPositions = async () => {
    const handle = await panel.evaluateHandle(node => {
      const positions = new Set<number>();
      node.addEventListener('scroll', () => positions.add(node.scrollTop), { passive: true });
      return positions;
    });
    return async () => {
      const positions = await handle.evaluate(async values => {
        await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
        return [...values];
      });
      await handle.dispose();
      return positions;
    };
  };
  return { panel, rootArticle, source, word, child, go, choose, checkRequest, top, path, release, branchServed, trackPositions, runtimeErrors };
}

test('a dragged reading menu settles, closes and returns keyboard focus without moving the passage', async ({ page }) => {
  const view = await reader(page, { reduce: false });
  const trigger = page.getByRole('button', { name: '更多阅读选项' });
  const menu = page.locator('[data-flow-menu]');
  const scrim = page.locator('[data-flow-menu-backdrop]');
  const before = await view.top();
  const rect = (await trigger.boundingBox())!;
  const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 150, y, { steps: 6 });
  await expect(scrim).toHaveCSS('opacity', '0.5');
  await page.mouse.move(x - 230, y, { steps: 4 });
  await page.mouse.up();
  await expect(menu).toHaveAttribute('aria-modal', 'true');
  await expect(scrim).toHaveCSS('opacity', '1');
  await expect(menu).toBeInViewport({ ratio: .99 });
  await page.getByRole('button', { name: '关闭阅读选项' }).click();
  await expect(menu).toBeHidden();
  await expect(scrim).toBeHidden();
  await expect(trigger).toBeFocused();
  await expect.poll(view.top).toBe(before);
  expect(view.runtimeErrors).toEqual([]);
});

test('untouched point-word action arrives smoothly and browser back restores the source', async ({ page }, info) => {
  await page.clock.install();
  const view = await reader(page, { reduce: false });
  await view.panel.evaluate(node => { node.scrollTop = 38; });
  const origin = await view.path();
  expect(origin).toBeTruthy();
  await view.choose();
  const before = await view.top();
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
  const positions = new Set<number>();
  const arrived = view.child.and(page.locator('[data-flow-arrival-mode="auto"]'));
  view.release(true);
  for (let frame = 0; frame < 120 && !await arrived.count(); frame++) {
    await page.clock.runFor(16);
    positions.add(await view.top());
  }
  await page.clock.resume();
  await expect(view.child).toHaveAttribute('data-flow-arrival-mode', 'auto');
  await expect(view.child).toBeInViewport({ ratio: .99 });
  await expect(view.child).toBeFocused();
  await expect(view.child).toHaveCSS('outline-style', 'none');
  await expect(view.child).toHaveAttribute('data-ink-phase', 'settled');
  await expect(view.child.locator('[data-flow-bent], [data-flow-ink]')).toHaveCount(0);
  await expect(view.go).toHaveCount(0);
  positions.delete(before);
  expect(positions.size).toBeGreaterThan(1);
  expect(await view.top()).toBeGreaterThan(before + 100);
  await page.screenshot({ path: info.outputPath('auto.png') });
  await page.goBack();
  await expect(view.child).toHaveCount(0);
  expect(await view.path()).toBe(origin);
  expect(await view.top()).toBe(before);
  await expect(view.word).toBeInViewport();
  expect(view.runtimeErrors).toEqual([]);
});

test('reduced motion lands once and preserves visible keyboard focus', async ({ page }, info) => {
  const view = await reader(page);
  await view.choose('keyboard');
  const stops = await view.trackPositions();
  view.release(true);
  await expect(view.child).toHaveAttribute('data-flow-arrival-mode', 'auto');
  await expect(view.child).toHaveCSS('outline-style', 'solid');
  await expect(view.child).toBeFocused();
  await expect(view.go).toHaveCount(0);
  expect(await stops()).toEqual([await view.top()]);
  expect(view.runtimeErrors).toEqual([]);
  await page.screenshot({ path: info.outputPath('keyboard-reduced.png') });
});

test('already readable quote keeps the current reading and offers no action', async ({ page }) => {
  const view = await reader(page, { short: true });
  await view.choose('keyboard');
  const before = await view.top();
  view.release(true);
  await expect(view.child).toHaveAttribute('data-flow-arrival-mode', 'already-readable');
  await expect(view.child).toBeInViewport({ ratio: .99 });
  await expect(view.word).toBeFocused();
  await expect(view.go).toHaveCount(0);
  expect(await view.top()).toBe(before);
});

test('an untrusted click during a real pointer press branches without taking over the reader', async ({ page }) => {
  const view = await reader(page);
  await page.mouse.move(30, 300);
  await page.mouse.down();
  const before = await view.top();
  await view.word.evaluate(node => node.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })));
  await view.checkRequest();
  view.release(true);
  await expect(view.go).toBeInViewport();
  await expect(view.child).not.toBeFocused();
  expect(await view.top()).toBe(before);
  await page.mouse.up();
});

test('choosing a word before its ink settles offers 去读', async ({ page }) => {
  const start = new Date('2026-11-28T00:00:00Z');
  await page.clock.install({ time: start });
  await page.clock.pauseAt(new Date(+start + 1000));
  const view = await reader(page, { early: true, reduce: false });
  await expect(view.source).toHaveAttribute('data-ink-phase', /^(entering|waiting)$/);
  const choosing = view.choose('keyboard');
  await expect(page.locator('[data-flow-stream]')).toHaveAttribute('data-pending', 'true');
  const before = await view.top();
  await page.clock.resume();
  await choosing;
  view.release(true);
  await expect(view.go).toBeInViewport();
  await expect(view.child).not.toBeFocused();
  await expect(view.word).toBeFocused();
  expect(await view.top()).toBe(before);
});

for (const interaction of ['wheel at the edge', 'move keyboard focus', 'open and close the thought sheet'] as const) {
  test('waiting reader can ' + interaction + ' before using 去读', async ({ page, browserName, isMobile }, info) => {
    test.skip(interaction === 'wheel at the edge' && browserName === 'webkit' && isMobile, 'Mobile WebKit Playwright cannot send mouse wheel events.');
    const view = await reader(page);
    if (interaction === 'wheel at the edge') await view.panel.evaluate(node => { node.scrollTop = 0; });
    await view.choose('keyboard');
    const before = await view.top();
    if (interaction === 'wheel at the edge') {
      expect(before).toBe(0);
      await page.mouse.move(30, 300);
      await page.mouse.wheel(0, -60);
    } else if (interaction === 'move keyboard focus') {
      await page.keyboard.press('ArrowRight');
      await expect(view.source.locator('[data-flow-anchor-id="text:1:2"]')).toBeFocused();
    } else {
      await page.getByRole('button', { name: '更多阅读选项' }).click();
      await page.getByRole('button', { name: '添一念' }).click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
    }
    view.release(true);
    await expect(view.go).toBeInViewport();
    await expect(view.child).not.toBeFocused();
    await expect.poll(view.top).toBe(before);
    if (interaction === 'wheel at the edge') await page.screenshot({ path: info.outputPath('manual-offer.png') });
    await view.go.click();
    await expect(view.child).toHaveAttribute('data-flow-arrival-mode', 'manual');
    await expect(view.child).toBeInViewport({ ratio: .99 });
    await expect(view.go).toHaveCount(0);
    expect(view.runtimeErrors).toEqual([]);
  });
}

test('new pointer input cancels an automatic scroll in progress', async ({ page }) => {
  await page.clock.install();
  const view = await reader(page, { reduce: false });
  await view.choose();
  const before = await view.top();
  await page.mouse.move(30, 300);
  const observed = await view.panel.evaluateHandle(node => {
    const sample = { interruptedAt: null as number | null };
    document.addEventListener('pointerdown', () => { sample.interruptedAt = node.scrollTop; }, { capture: true, once: true });
    return sample;
  });
  // Keep real pointer input between scroll frames even on a busy CI host.
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
  view.release(true);
  let intermediate = before;
  for (let frame = 0; frame < 120 && intermediate <= before + 7; frame++) {
    await page.clock.runFor(16);
    intermediate = await view.top();
  }
  expect(intermediate).toBeGreaterThan(before + 7);
  await page.mouse.down();
  await page.mouse.up();
  await page.clock.runFor(360);
  // A gesture can arrive after the quote enters the clear band. The dock
  // is only shown if the quote still needs an explicit handoff.
  await expect(view.go.or(view.child.and(page.locator('[data-flow-arrival-mode="manual"]')))).toBeVisible();
  const interruptedAt = await observed.evaluate(value => value.interruptedAt);
  expect(interruptedAt).toBeGreaterThan(before + 7);
  expect(await view.top()).toBe(interruptedAt);
  await expect(view.child).not.toHaveAttribute('data-flow-arrival-mode', 'auto');
  await expect(view.child).not.toBeFocused();
  expect(view.runtimeErrors).toEqual([]);
});

test('a rejected quote stays at the original reading position', async ({ page }) => {
  const view = await reader(page, { short: true });
  await view.choose();
  const before = await view.top();
  const origin = await view.path();
  view.release(false);
  await expect(page.getByRole('button', { name: '留在原句' })).toBeInViewport();
  await expect(view.child).toHaveCount(0);
  await expect(view.go).toHaveCount(0);
  expect(await view.top()).toBe(before);
  expect(await view.path()).toBe(origin);
  expect(view.runtimeErrors).toEqual([]);
});

test('stopping the wait prevents a delayed reply from taking over the reader', async ({ page }) => {
  const view = await reader(page, { short: true });
  await view.choose('keyboard');
  const before = await view.top();
  const origin = await view.path();
  await page.getByRole('button', { name: '停止展开' }).click();
  view.release(true);
  await view.branchServed;
  await expect(view.child).toHaveCount(0);
  await expect(view.go).toHaveCount(0);
  expect(await view.top()).toBe(before);
  expect(await view.path()).toBe(origin);
  expect(view.runtimeErrors).toEqual([]);
});
