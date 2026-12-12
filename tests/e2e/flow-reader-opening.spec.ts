import { expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { runFlow } from '@/lib/flow/service';
import type { FlowEvent, FlowRequest } from '@/lib/flow/contracts';

test('preview starts before session response and a restored reading never flashes the default', async ({ page }) => {
  const owner = randomUUID(), errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const calls: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/flow/session', async route => {
    await gate;
    await route.fulfill({ json: { ready: true } });
  });
  await page.route('**/api/flow', async route => {
    const request = route.request().postDataJSON() as FlowRequest;
    if (request.prefetch) return route.abort();
    calls.push(request.op);
    if (request.op !== 'open' || request.seed !== '' || request.chainId || request.restartFrom) return route.abort();
    const events: FlowEvent[] = [];
    await runFlow(request, owner, new AbortController().signal, event => events.push(event));
    await route.fulfill({ contentType: 'application/x-ndjson', body: events.map(event => JSON.stringify(event)).join('\n') + '\n' });
  });
  await page.goto('/InfiDao', { waitUntil: 'domcontentloaded' });
  await expect(page).toHaveTitle(/六经注我/);
  const preview = page.locator('[data-phase][data-has-quote="true"]');
  try {
    await expect(preview).toContainText('知止而後有定');
    await expect(page.locator('[data-flow-frame]')).toHaveCount(0);
    expect(calls).toEqual([]);
  } finally { release(); }
  const frame = page.locator('[data-flow-frame][data-flow-ready="true"]').first();
  await expect(frame).toContainText('排在');
  await expect(preview).toHaveCount(0);
  const id = await frame.getAttribute('data-flow-frame');
  await page.addInitScript(() => {
    const observer = new MutationObserver(() => {
      if (document.querySelector('[data-phase][data-has-quote="true"]') && !document.querySelector('[data-flow-frame]')) {
        document.documentElement.dataset.strayOpening = 'true';
      }
    });
    observer.observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-has-quote'] });
  });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(frame).toHaveAttribute('data-flow-frame', id!);
  await expect(page.locator('html')).not.toHaveAttribute('data-stray-opening', 'true');
  expect(calls).toEqual(['open']);
  expect(errors).toEqual([]);
});
