/** @jest-environment node */
import { createFlowBudget, flowBudgetLimits, serverFlowBudget, type FlowBudgetLimits } from '@/lib/flow/request-budget';
import { MemoryDocumentBackend } from '@/lib/flow/session-store';
import { chargeFlowModel, reserveFlowModels, withFlowModelBudget } from '@/lib/flow/model-budget';

const limits: FlowBudgetLimits = { concurrentSite: 3, concurrentOwner: 1, concurrentIP: 2,
  requestsSite: 20, requestsOwner: 10, requestsIP: 10, modelsSite: 4, modelsOwner: 2, modelsIP: 3 };
function setup(overrides: Partial<FlowBudgetLimits> = {}) {
  let now = 1_800_000_000_000;
  const backend = new MemoryDocumentBackend(() => now);
  const worker = () => createFlowBudget(backend, 'test:budget', { ...limits, ...overrides });
  return { worker, backend, advance(ms: number) { now += ms; } };
}
test('independent workers share concurrency limits; disconnect releases only its own lease', async () => {
  const f = setup(), a = f.worker(), b = f.worker();
  const results = await Promise.allSettled([a.acquire('one', 'ip'), b.acquire('one', 'ip')]);
  expect(results.filter(item => item.status === 'fulfilled')).toHaveLength(1);
  const first = (results.find(item => item.status === 'fulfilled') as PromiseFulfilledResult<Awaited<ReturnType<typeof a.acquire>>>).value;
  const second = await b.acquire('two', 'ip');
  await expect(a.acquire('three', 'ip')).rejects.toMatchObject({ code: 'BUDGET_REACHED' });
  await first.release(); const third = await b.acquire('one', 'ip'); await first.release();
  await expect(a.acquire('one', 'other-ip')).rejects.toMatchObject({ code: 'BUDGET_REACHED' });
  await Promise.all([second.release(), third.release()]);
});
test('model charges are atomic across workers and run before model work', async () => {
  const f = setup(), a = await f.worker().acquire('one', 'ip'), b = await f.worker().acquire('two', 'ip');
  let calls = 0;
  const generate = () => withFlowModelBudget(a, async () => { await chargeFlowModel(); calls++; });
  await generate(); await generate();
  await expect(generate()).rejects.toMatchObject({ code: 'BUDGET_REACHED' }); expect(calls).toBe(2);
  await b.chargeModel(); await expect(b.chargeModel()).rejects.toMatchObject({ code: 'BUDGET_REACHED' });
});
test('expired leases cannot charge; request windows reset without resetting daily model totals', async () => {
  const f = setup({ requestsOwner: 1 });
  const first = await f.worker().acquire('one', 'ip'); await first.chargeModel(); await first.release();
  await expect(f.worker().acquire('one', 'ip')).rejects.toMatchObject({ code: 'BUDGET_REACHED' });
  f.advance(60_000); const second = await f.worker().acquire('one', 'ip'); await second.chargeModel();
  await expect(second.chargeModel()).rejects.toMatchObject({ code: 'BUDGET_REACHED' });
  f.advance(120_001); await expect(second.chargeModel()).rejects.toMatchObject({ code: 'BUDGET_REACHED' });
  f.advance(86400_000); const nextDay = await f.worker().acquire('one', 'ip'); await nextDay.chargeModel();
});
test('site caps also apply when owners and IPs differ, and zero disables new work', async () => {
  const f = setup({ modelsSite: 1, concurrentSite: 2 });
  const a = await f.worker().acquire('a', 'a'), b = await f.worker().acquire('b', 'b');
  await expect(f.worker().acquire('c', 'c')).rejects.toMatchObject({ code: 'BUDGET_REACHED' });
  await a.chargeModel(); await expect(b.chargeModel()).rejects.toMatchObject({ code: 'BUDGET_REACHED' });
  await expect(setup({ concurrentSite: 0 }).worker().acquire('a', 'a')).rejects.toMatchObject({ code: 'BUDGET_REACHED' });
});
test('production requires explicit valid limits and a charging context', async () => {
  const original = process.env;
  process.env = { ...original, NODE_ENV: 'production' }; delete process.env.FLOW_MAX_ACTIVE_SITE;
  try {
    expect(flowBudgetLimits).toThrow('在线阅读尚未开放');
    await expect(chargeFlowModel()).rejects.toMatchObject({ code: 'BUDGET_UNCONFIGURED' });
    await expect(reserveFlowModels(2)).rejects.toMatchObject({ code: 'BUDGET_UNCONFIGURED' });
    process.env.FLOW_MAX_ACTIVE_SITE = ' ';
    expect(flowBudgetLimits).toThrow('在线阅读尚未配置好');
  } finally { process.env = original; }
});

test('reservation is atomic across workers and cannot be stolen by unreserved calls', async () => {
  const f = setup({ modelsSite: 3, modelsOwner: 3, modelsIP: 3 });
  const a = await f.worker().acquire('a', 'a'), b = await f.worker().acquire('b', 'b');
  const results = await Promise.allSettled([a.reserveModels(3), b.reserveModels(3)]);
  expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
  const winner = results[0]!.status === 'fulfilled' ? a : b, loser = winner === a ? b : a;
  await expect(loser.chargeModel()).rejects.toMatchObject({ code: 'BUDGET_REACHED' });
  const before = JSON.parse((await f.backend.read('test:budget')).value!);
  expect(before.counters.site.models).toBe(0);
  await winner.chargeModel(); await winner.chargeModel(); await winner.chargeModel();
  await expect(winner.chargeModel()).rejects.toMatchObject({ code: 'BUDGET_REACHED' });
});

test.each(['owner', 'ip'] as const)('holds also enforce the %s cap independently', async scope => {
  const f = setup({ concurrentOwner: 2, modelsSite: 20, modelsOwner: scope === 'owner' ? 3 : 20, modelsIP: scope === 'ip' ? 3 : 20 });
  const a = await f.worker().acquire('a', 'a');
  const b = await f.worker().acquire(scope === 'owner' ? 'a' : 'b', scope === 'ip' ? 'a' : 'b');
  await a.reserveModels(2);
  await expect(b.reserveModels(2)).rejects.toMatchObject({ code: 'BUDGET_REACHED' });
  await b.reserveModels(1); await b.chargeModel(); await a.chargeModel(); await a.chargeModel();
});

test.each(['release', 'expiry'] as const)('%s returns unused holds but never refunds actual calls', async ending => {
  const f = setup({ modelsSite: 3, modelsOwner: 3, modelsIP: 3 });
  const a = await f.worker().acquire('a', 'a');
  await a.reserveModels(3); await a.chargeModel();
  if (ending === 'release') await a.release(); else f.advance(120_001);
  const b = await f.worker().acquire('a', 'a');
  await expect(b.reserveModels(3)).rejects.toMatchObject({ code: 'BUDGET_REACHED' });
  await b.reserveModels(2); await b.chargeModel(); await b.chargeModel();
  await expect(a.reserveModels(1)).rejects.toMatchObject({ code: 'BUDGET_REACHED' });
  await expect(a.chargeModel()).rejects.toMatchObject({ code: 'BUDGET_REACHED' });
});

test('live holds survive the UTC day boundary while daily actual usage resets', async () => {
  const f = setup({ modelsSite: 3, modelsOwner: 3, modelsIP: 3 });
  const now = (await f.backend.read('test:budget')).now;
  f.advance(86400_000 - now % 86400_000 - 1000);
  const a = await f.worker().acquire('a', 'a');
  await a.reserveModels(3); await a.chargeModel();
  f.advance(2000);
  const b = await f.worker().acquire('b', 'b');
  await expect(b.reserveModels(2)).rejects.toMatchObject({ code: 'BUDGET_REACHED' });
  await b.reserveModels(1); await b.chargeModel(); await a.chargeModel(); await a.chargeModel();
  expect(JSON.parse((await f.backend.read('test:budget')).value!).counters.site.models).toBe(3);
});

test('a failed optional repair hold preserves the mandatory review allowance', async () => {
  const a = await setup({ modelsSite: 3, modelsOwner: 3, modelsIP: 3 }).worker().acquire('a', 'a');
  await withFlowModelBudget(a, async () => {
    await reserveFlowModels(3); await chargeFlowModel(); await chargeFlowModel();
    await expect(reserveFlowModels(1)).rejects.toMatchObject({ code: 'BUDGET_REACHED' });
    await chargeFlowModel();
    await expect(chargeFlowModel()).rejects.toMatchObject({ code: 'BUDGET_REACHED' });
  });
});

test('preparation checks three calls of headroom without holding them away from foreground work', async () => {
  const f = setup({ concurrentOwner: 2, modelsOwner: 5, modelsIP: 5, modelsSite: 5 });
  const background = await f.worker().acquire('one', 'ip');
  await background.reserveModels(2, 3);
  const saved = JSON.parse((await f.backend.read('test:budget')).value!);
  expect(Object.values(saved.active).map((entry: any) => entry.reservedModels)).toEqual([2]);
  const foreground = await f.worker().acquire('one', 'ip');
  await foreground.reserveModels(3);
  await foreground.chargeModel(); await foreground.chargeModel(); await foreground.chargeModel();
  await background.chargeModel(); await background.chargeModel();
  expect(JSON.parse((await f.backend.read('test:budget')).value!).counters.site.models).toBe(5);
  await expect(foreground.chargeModel()).rejects.toMatchObject({ code: 'BUDGET_REACHED' });
});

test('declining a preparation leaves the final two calls available to manual continuation', async () => {
  const f = setup({ modelsOwner: 2, modelsIP: 2, modelsSite: 2 });
  const request = await f.worker().acquire('one', 'ip');
  await expect(request.reserveModels(2, 3)).rejects.toMatchObject({ code: 'BUDGET_REACHED' });
  await request.reserveModels(2); await request.chargeModel(); await request.chargeModel();
  expect(JSON.parse((await f.backend.read('test:budget')).value!).counters.site.models).toBe(2);
});

test('a private budget namespace cannot reset or increase the original public counters', async () => {
  const original = process.env;
  process.env = { ...original, NODE_ENV: 'development', FLOW_REDIS_NAMESPACE: 'isolated-budget-test',
    FLOW_MODEL_CALLS_DAY_OWNER: '1', FLOW_MODEL_CALLS_DAY_IP: '1', FLOW_MODEL_CALLS_DAY_SITE: '1' };
  delete process.env.FLOW_REDIS_URL;
  delete process.env.FLOW_BUDGET_NAMESPACE;
  try {
    const publicLease = await (await serverFlowBudget()).acquire('owner', 'ip');
    await publicLease.chargeModel(); await publicLease.release();
    process.env.FLOW_BUDGET_NAMESPACE = 'isolated-budget-test-private';
    process.env.FLOW_MODEL_CALLS_DAY_OWNER = '2'; process.env.FLOW_MODEL_CALLS_DAY_IP = '2'; process.env.FLOW_MODEL_CALLS_DAY_SITE = '2';
    const privateLease = await (await serverFlowBudget()).acquire('owner', 'ip');
    await privateLease.chargeModel(); await privateLease.chargeModel();
    await expect(privateLease.chargeModel()).rejects.toMatchObject({ code: 'BUDGET_REACHED' });
    await privateLease.release();
    delete process.env.FLOW_BUDGET_NAMESPACE;
    process.env.FLOW_MODEL_CALLS_DAY_OWNER = '1'; process.env.FLOW_MODEL_CALLS_DAY_IP = '1'; process.env.FLOW_MODEL_CALLS_DAY_SITE = '1';
    const unchangedPublicLease = await (await serverFlowBudget()).acquire('owner', 'ip');
    await expect(unchangedPublicLease.chargeModel()).rejects.toMatchObject({ code: 'BUDGET_REACHED' });
    await unchangedPublicLease.release();
    process.env.FLOW_BUDGET_NAMESPACE = 'invalid:namespace';
    await expect(serverFlowBudget()).rejects.toMatchObject({ code: 'BUDGET_UNCONFIGURED' });
  } finally { process.env = original; }
});

test('a tap during the last paragraph waits for the same owner without overlapping or charging twice', async () => {
  const f = setup({ requestsOwner: 2, concurrentIP: 1 });
  const previous = await f.worker().acquire('one', 'ip');
  const signal = new AbortController().signal;
  const next = f.worker().acquire('one', 'ip', signal);
  await expect(f.worker().acquire('someone-else', 'ip', signal)).rejects.toMatchObject({ code: 'BUDGET_REACHED' });
  await previous.release();
  const branch = await next;
  await branch.release();
  await expect(f.worker().acquire('one', 'ip', signal)).rejects.toMatchObject({ code: 'BUDGET_REACHED' });
});

test('cancelling a queued tap leaves no lease or request charge', async () => {
  const f = setup({ requestsOwner: 2 });
  const first = await f.worker().acquire('one', 'ip');
  const controller = new AbortController();
  const next = f.worker().acquire('one', 'ip', controller.signal);
  await new Promise(resolve => setTimeout(resolve, 10));
  controller.abort();
  await expect(next).rejects.toMatchObject({ name: 'AbortError' });
  await first.release();
  const replacement = await f.worker().acquire('one', 'ip');
  await replacement.release();
});
