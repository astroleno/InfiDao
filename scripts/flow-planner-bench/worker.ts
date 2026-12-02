import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, readdirSync, realpathSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { activePoetryPassage } from '@/lib/content/store';
import { resolveContentScope } from '@/lib/content/scope';
import type { ContentScope } from '@/lib/content/contracts';
import { candidatesFor, checkedQuote, findFlowPassage } from '@/lib/flow/candidates';
import { FlowError, flowRequestSchema, type FlowEvent, type FlowFrame, type FlowRequest, type FlowStageTimings } from '@/lib/flow/contracts';
import { selectedLexeme } from '@/lib/flow/lexemes';
import { flowModelConfig } from '@/lib/flow/model';
import { withFlowModelBudget } from '@/lib/flow/model-budget';
import { runFlow } from '@/lib/flow/service';
import { createSessionStore, MemoryDocumentBackend } from '@/lib/flow/session-store';
import { flowStageTimings, recordFlowStreamEmission, withFlowTimings } from '@/lib/flow/timings';
import { checkedFrame, checkWindows, EvidenceError, exactRange, scopedPassages, windowsAtEmission, type InputCandidate } from './evidence.mts';
import { modelLimit, providerStopStatuses, safeCode, safeRequest, sanitizeCue, sanitizePlan, sha } from './pair-format.mjs';

const checkout = realpathSync(process.cwd());
const sqliteAvailable = Boolean(process.getBuiltinModule?.('node:sqlite'));
const measuredModules = ['candidates', 'contracts', 'lexemes', 'model', 'model-budget', 'service', 'session-store', 'timings'];
type Observer = NonNullable<Parameters<typeof runFlow>[5]>;
type Snapshot = Parameters<Observer>[0];
type Range = Snapshot['compact'][number];
type Phase = 'plan' | 'generate' | 'review';
type Receipt = { phase: Phase; optionsSha256: string; httpStatus?: number; networkError?: boolean };
type Point = { request: FlowRequest; scope: ContentScope; sourceCheck: Awaited<ReturnType<typeof checkSource>> };
type QuoteEvent = { frame: FlowFrame; generationCount: number };
type Message = { op: 'prepare'; mode: 'mock' | 'live'; arm: string; points: Array<{ id: string; request: unknown }> } |
  { op: 'run' | 'verify'; mode: 'mock' | 'live'; arm: string; pointId: string };

function fail(code: string, message = code, status = 422): never { throw new FlowError(code, message, status); }
const codeOf = (cause: unknown, signal?: AbortSignal) => signal?.aborted ? 'TIMEOUT' :
  cause instanceof FlowError || cause instanceof EvidenceError ? safeCode(cause.code, 'FLOW_ERROR') : 'LOCAL_SERVICE_ERROR';
const rangeCopy = ({ sourceId, corpusVersion, textHash, start, end, selectedStart }: Range) =>
  ({ sourceId, corpusVersion, textHash, start, end, ...(selectedStart !== undefined && { selectedStart }) });

function corpusIdentity() {
  const dataRoot = realpathSync(resolve(checkout, 'data'));
  const files = new Map<string, string>();
  const read = (path: string) => {
    const real = realpathSync(resolve(dataRoot, path));
    if (!real.startsWith(dataRoot + sep)) fail('CORPUS_FILE_OUTSIDE_DATA');
    const bytes = readFileSync(real);
    files.set(path, sha(bytes));
    return bytes;
  };
  const core = JSON.parse(read('corpus-manifest.json').toString()) as { files: { path: string }[] };
  for (const entry of core.files) read(relative('data', entry.path));
  const catalog = JSON.parse(read('content-packs/manifest.json').toString()) as { poetryManifests: string[] };
  for (const path of catalog.poetryManifests) {
    const poetry = JSON.parse(read(path).toString()) as { shards: { path: string; sha256: string }[] };
    for (const shard of poetry.shards) {
      read(shard.path);
      if (files.get(shard.path) !== shard.sha256) fail('CORPUS_SHARD_CHECKSUM_MISMATCH');
    }
  }
  return sha(JSON.stringify([...files.entries()].sort()));
}

function runtimeIdentity() {
  const paths = measuredModules.map(name => require.resolve('@/lib/flow/' + name));
  paths.push(require.resolve('@/lib/content/store'), require.resolve('@/lib/data/corpus'));
  const modules = Object.fromEntries(paths.map(path => {
    const resolved = realpathSync(path);
    if (!resolved.startsWith(checkout + sep)) fail('MODULE_OUTSIDE_CHECKOUT');
    return [relative(checkout, resolved), sha(readFileSync(resolved))];
  }));
  const digest = createHash('sha256');
  const roots = ['src/lib/flow', 'src/lib/content', 'src/lib/data', 'src/lib/search', 'shared/content', 'shared/flow'];
  const collect = (directory: string): string[] => readdirSync(directory, { withFileTypes: true })
    .flatMap(item => item.isDirectory() ? collect(resolve(directory, item.name)) : item.isFile() ? [resolve(directory, item.name)] : []);
  const files = roots.flatMap(root => collect(resolve(checkout, root))).concat(
    ['data/corpus-manifest.json', 'data/content-packs/manifest.json', 'package-lock.json', 'tsconfig.json'].map(path => resolve(checkout, path))).sort();
  for (const path of files) digest.update(relative(checkout, path)).update('\0').update(readFileSync(path)).update('\0');
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: checkout, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  return { checkout, commit, modules, corpusSha256: corpusIdentity(), runtimeSha256: digest.digest('hex'),
    dependencyLockSha256: sha(readFileSync(resolve(checkout, 'package-lock.json'))) };
}

async function checkSource(request: FlowRequest, scope: ContentScope) {
  const source = request.restartFrom;
  if (!source || !request.selection) return { kind: 'open', seedSha256: sha(request.seed!), sourceIdentity: null };
  const read = scopedPassages(scope, findFlowPassage, activePoetryPassage);
  const row = await read(source);
  if (!row || !exactRange(row.text, source.quoteStart, source.quoteEnd)) fail('POINT_SOURCE_IDENTITY_MISMATCH');
  const quote = row.text.slice(source.quoteStart, source.quoteEnd);
  checkedQuote(row, quote, source.quoteStart);
  const { label, start, end } = selectedLexeme({ fullText: row.text, quote, textHash: row.textHash,
    corpusVersion: row.corpusVersion } as FlowFrame, request.selection);
  if (start < source.quoteStart || end > source.quoteEnd || row.text.slice(start, end) !== label) fail('POINT_SELECTION_MISMATCH');
  return { kind: 'click', sourceIdentity: { ...source, pack: row.work?.packId ?? 'core', quote,
    selectedWord: label, selection: { start, end } } };
}

const nativeFetch = globalThis.fetch;
const mockEndpoint = 'https://flow-bench.invalid/chat/completions';
let provider: ReturnType<typeof flowModelConfig>;
let runtime: ReturnType<typeof runtimeIdentity>;
let mode: Message['mode'];
let arm: string;
let busy = false;
const points = new Map<string, Point>();
const visited = new Set<string>();

async function capturePlanning(response: Response, clean: (text: string) => string, signal: AbortSignal) {
  const reader = response.body?.getReader();
  if (!reader) return { capture: 'empty' };
  let size = 0, deadline: NodeJS.Timeout | undefined;
  const decoder = new TextDecoder();
  const timeout = new Promise<never>((_, reject) => { deadline = setTimeout(() => reject(new Error('capture timeout')), 2000); });
  try {
    let buffer = '';
    for (;;) {
      const part = await Promise.race([reader.read(), timeout]);
      if (signal.aborted) return { capture: 'aborted' };
      if (part.done) break;
      size += part.value.byteLength;
      if (size > 128 * 1024) return { capture: 'too_large' };
      buffer += decoder.decode(part.value, { stream: true });
    }
    const result = JSON.parse(buffer + decoder.decode());
    const raw = result?.choices?.[0]?.message?.content;
    const plan = typeof raw === 'string' ? sanitizePlan(JSON.parse(raw), clean) : null;
    return plan ? { capture: 'ok', ...plan } : { capture: 'unsupported_shape' };
  } catch { return { capture: 'unavailable' }; }
  finally {
    clearTimeout(deadline);
    void reader.cancel().catch(() => {});
  }
}

function mockReview(answer: unknown) {
  const content = JSON.stringify(answer);
  const midpoint = content.indexOf('reflection');
  const data = [content.slice(0, midpoint), content.slice(midpoint)].map(value =>
    'data: ' + JSON.stringify({ choices: [{ delta: { content: value } }] }));
  data.push('data: ' + JSON.stringify({ choices: [{ finish_reason: 'stop' }] }), 'data: [DONE]', '');
  return new Response(data.join('\n\n'), { headers: { 'Content-Type': 'text/event-stream' } });
}

function mockReply(pointId: string, phase: Phase, value: Record<string, unknown>, generationNumber: number) {
  if (pointId === 'mock-provider-stop') return new Response('fixture', { status: 429 });
  let answer;
  if (phase === 'plan') {
    if (pointId === 'mock-plan-error') return Response.json({ choices: [{ message: { content: 'broken json' } }] });
    const cues = [{ pack: 'core', kind: 'quote', text: '物有本末' }, ...(pointId === 'mock-unknown-cue-key' ?
      [{ pack: 'core', kind: 'quote', text: '克己复礼', privateFixtureMetadata: 'private-fixture-unknown-cue-value' }] : [])];
    answer =
      { focus: '从古典论述理解读书、礼义和践行之间的关系', direction: '在古典论述中把原句所述的做法与践行关系再读清楚',
        sense: '此处读的是人的行为与践行之间的关系', supported: true, terms: ['学问', '礼义', '践行', '君子'],
        cues, authorization: 'private-fixture-response' };
  } else if (phase === 'generate') {
    if (pointId === 'mock-repair' && generationNumber === 1) return Response.json({ choices: [{ message: { content: 'broken json' } }] });
    const choices = value.candidates as InputCandidate[];
    const picked = choices.find(row => row.sourceId.startsWith('rysxguji-')) ?? choices[0];
    const quote = picked?.text.match(/[^。！？；\r\n]{7,35}[。！？；]?/u)?.[0];
    answer = { frames: picked && quote ? [{ sourceId: picked.sourceId, quote,
      ...(picked.excerptStart !== undefined && { quoteStart: picked.excerptStart + picked.text.indexOf(quote) }),
      meaning: '', reflection: '这一条材料让阅读中的行动及其条件能够被具体核对。', anchors: [], relevance: .96 }] : [] };
  } else {
    const frames = value.frames as Array<{ id: string }>;
    answer = { frames: frames.map(frame => ({ id: frame.id, relevant: true, meaning: '', advance: '补充原句中的行为条件',
      reflection: '这条经文补出了行为之前需要分辨的边界，可以据原文里的条件核对这一层意思。', anchorIds: [] })) };
    return mockReview(answer);
  }
  return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(answer) } }] });
}

async function run(pointId: string) {
  const point = points.get(pointId);
  if (!point?.sourceCheck || visited.has(pointId)) fail('RUN_NOT_PERMITTED');
  visited.add(pointId);
  const signal = AbortSignal.timeout(90000);
  const clean = (text: string) => provider.key ? text.split(provider.key).join('[REDACTED]') : text;
  const receipts: Receipt[] = [];
  const generations: InputCandidate[][] = [];
  let reserved = 0, charged = 0, observation: Snapshot | undefined;
  let planningCapture: Promise<object> | undefined;
  let firstEventMs: number | null = null, firstQuoteMs: number | null = null, failure: { code: string; status?: number } | null = null;
  let firstQuote: QuoteEvent | undefined, finalQuote: QuoteEvent | undefined, readyFrame: FlowFrame | undefined;
  let terminal: FlowEvent | undefined, productionTimings: FlowStageTimings | undefined;
  const events: Array<{ type: string; atMs: number; hasQuote: boolean; generationCount: number }> = [];
  const request = { ...point.request, requestId: randomUUID() };
  globalThis.fetch = async (url, init) => {
    if (url !== provider.endpoint || init?.method !== 'POST') fail('EXTERNAL_FETCH_BLOCKED');
    if (receipts.some(receipt => providerStopStatuses.includes(receipt.httpStatus ?? 0))) fail('PROVIDER_STOP', 'Provider stopped', 429);
    if (receipts.length >= charged || receipts.length >= modelLimit) fail('BUDGET_REACHED', 'Local cap', 429);
    const body = JSON.parse(String(init.body));
    const userMessage = body.messages?.find((message: { role: string }) => message.role === 'user')?.content;
    const payload = JSON.parse(userMessage);
    const phase: Phase = Array.isArray(payload.candidates) ? 'generate' : Array.isArray(payload.frames) ? 'review' : 'plan';
    const options = { model: body.model, thinking: body.thinking, response_format: body.response_format,
      max_tokens: body.max_tokens, temperature: body.temperature, stream: body.stream, stream_options: body.stream_options };
    if (body.model !== provider.model || body.thinking?.type !== 'disabled' || body.response_format?.type !== 'json_object' ||
        body.max_tokens !== 4608 || body.temperature !== .2 || body.stream !== (phase === 'review') ||
        (body.stream ? body.stream_options?.include_usage !== true : body.stream_options !== undefined)) fail('PROVIDER_OPTIONS_MISMATCH');
    const receipt: Receipt = { phase, optionsSha256: sha(JSON.stringify(options)) };
    if (phase === 'generate') generations.push(payload.candidates.map(({ sourceId, text, excerptStart }: InputCandidate) =>
      ({ sourceId, text, ...(excerptStart !== undefined && { excerptStart }) })));
    receipts.push(receipt);
    try {
      const response = mode === 'mock' ? mockReply(pointId, phase, payload, generations.length) :
        await nativeFetch(url, { ...init, redirect: 'error' });
      receipt.httpStatus = response.status;
      if (phase === 'plan' && receipts.length === 1 && !body.stream) {
        if (!response.ok) planningCapture = Promise.resolve({ capture: 'http_error' });
        else if (!response.headers.get('content-type')?.includes('json')) planningCapture = Promise.resolve({ capture: 'not_json' });
        else {
          try { planningCapture = capturePlanning(response.clone(), clean, signal); }
          catch { planningCapture = Promise.resolve({ capture: 'clone_unavailable' }); }
        }
      }
      return response;
    } catch (cause) {
      receipt.networkError = true;
      throw cause;
    }
  };
  const store = createSessionStore(new MemoryDocumentBackend(), { createId: randomUUID });
  const owner = randomUUID(), start = performance.now();
  const emit = (event: FlowEvent) => {
    if (event.requestId !== request.requestId) fail('EVENT_REQUEST_MISMATCH');
    const atMs = performance.now() - start;
    firstEventMs ??= atMs;
    const frame = event.type === 'error' ? undefined : event.chain.frames.find(frame => frame.quote.trim().length > 0);
    const quote = frame ? { frame, generationCount: generations.length } : undefined;
    if (quote && firstQuoteMs === null) { firstQuoteMs = atMs; firstQuote = quote; }
    events.push({ type: event.type, atMs, hasQuote: !!frame, generationCount: generations.length });
    // Matches the publication point of the production route after enqueue.
    recordFlowStreamEmission(event);
    if (event.type === 'frame' && frame?.ready) readyFrame = frame;
    if (event.type === 'error' || event.type === 'done') terminal = event;
    if (event.type === 'done' && event.chain.frames.length === 1) finalQuote = quote;
  };
  try {
    await withFlowTimings('open', async () => {
      try {
        await withFlowModelBudget({
          async reserveModels(count, headroom = 0) {
            if (charged + reserved + count + headroom > modelLimit) fail('BUDGET_REACHED', 'Local reserve cap', 429);
            reserved += count;
          },
          async chargeModel() {
            if (!reserved || charged >= modelLimit) fail('BUDGET_REACHED', 'Local model cap', 429);
            reserved--;
            charged++;
          },
        }, () => runFlow(request, owner, signal, emit, store, value => { observation = value; }));
      } catch (cause) {
        failure = { code: codeOf(cause, signal), ...(cause instanceof FlowError && { status: cause.status }) };
        emit({ type: 'error', requestId: request.requestId, code: failure.code, message: '' });
      } finally { productionTimings = flowStageTimings(); }
    }, true);
  } finally { globalThis.fetch = () => Promise.reject(new Error('EXTERNAL_FETCH_BLOCKED')); }
  const totalMs = performance.now() - start;
  const read = scopedPassages(point.scope, findFlowPassage, activePoetryPassage);
  let windowAudit = null;
  try {
    if (observation) {
      windowAudit = await checkWindows(point.scope, observation, generations, read);
      if (windowAudit.generationInputs.some(row => !row.matchesCompact)) failure ??= { code: 'GENERATION_WINDOW_MISMATCH' };
    } else if (firstQuote || finalQuote || generations.length) failure ??= { code: 'RETRIEVAL_OBSERVATION_MISSING' };
  } catch (cause) { failure ??= { code: codeOf(cause) }; }
  const validate = ({ frame, generationCount }: QuoteEvent) =>
    checkedFrame(frame, windowsAtEmission(observation, windowAudit, generationCount), read);
  let delivery = null;
  let firstQuoteVerified = firstQuote ? false : null;
  try {
    if (firstQuote) {
      firstQuoteVerified = (await validate(firstQuote)).verified;
      if (!firstQuoteVerified) failure ??= { code: 'FIRST_QUOTE_UNVERIFIED' };
    }
    if (finalQuote && terminal?.type === 'done') {
      delivery = await validate(finalQuote);
      if (!delivery.ready || !delivery.verified || !readyFrame || !isDeepStrictEqual(readyFrame, finalQuote.frame)) {
        failure ??= { code: 'DELIVERY_UNVERIFIED' };
      }
    }
  } catch (cause) { failure ??= { code: codeOf(cause) }; }
  if (!terminal) failure ??= { code: 'TERMINAL_MISSING' };
  const exposedCues = (observation as (Snapshot & {
    verifiedCues?: readonly { cue: unknown; sourceId: string; quote?: string }[];
  }) | undefined)?.verifiedCues;
  const verifiedCues = Array.isArray(exposedCues) ? exposedCues.flatMap(({ cue, sourceId, quote }) => {
    const safe = sanitizeCue(cue, clean);
    return safe && typeof sourceId === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/.test(sourceId)
      ? [{ cue: safe, sourceId, ...(typeof quote === 'string' && { quote }) }] : [];
  }) : null;
  const snapshot = observation ? {
    terms: [...observation.terms], focus: observation.focus, verifiedCues,
    exclude: [...observation.exclude], previousQuotes: [...observation.previousQuotes],
    ...(observation.force ? { force: { sourceId: observation.force.sourceId, quote: observation.force.quote } } : {}),
    scope: { packIds: [...observation.scope.packIds], versions: observation.scope.versions, fingerprint: observation.scope.fingerprint,
      unavailable: [...observation.scope.unavailable] },
    recalled: observation.recalled.map(rangeCopy), compact: observation.compact.map(rangeCopy),
  } : null;
  const planning = await planningCapture ?? { capture: 'not_observed' };
  const count = (phase: Phase) => receipts.filter(row => row.phase === phase).length;
  const byPhase = { plan: count('plan'), generate: count('generate'), review: count('review') };
  return { pointId, arm, status: failure ? 'error' : terminal?.type === 'done' && delivery?.ready && delivery.verified ? 'ok' : 'error',
    sourceCheck: point.sourceCheck, snapshot, delivery, timings: { firstEventMs, firstQuoteMs, totalMs, ...productionTimings },
    terminal: terminal ? { type: terminal.type, ready: delivery?.ready === true } : null, events, firstQuoteVerified,
    planning, windowAudit,
    calls: { charged, sent: receipts.length, repair: Math.max(0, byPhase.generate - 1), byPhase, receipts, mock: mode === 'mock' },
    error: failure ?? (delivery?.ready && delivery.verified ? null : { code: 'DELIVERY_UNVERIFIED' }),
  };
}

async function prepare(message: Extract<Message, { op: 'prepare' }>) {
  if (runtime || process.version !== 'v22.22.0' || !sqliteAvailable) fail('WORKER_PREFLIGHT_FAILED');
  runtime = runtimeIdentity();
  mode = message.mode;
  arm = message.arm;
  if (mode === 'mock') {
    process.env.FLOW_API_KEY = 'private-fixture-api-key';
    process.env.FLOW_BASE_URL = mockEndpoint;
    process.env.FLOW_MODEL = 'fixed-pair-fixture';
  }
  try { provider = flowModelConfig(); } catch { fail('PROVIDER_UNAVAILABLE'); }
  let endpoint;
  try { endpoint = new URL(provider.endpoint); } catch { fail('INVALID_PROVIDER_ENDPOINT'); }
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) fail('INVALID_PROVIDER_ENDPOINT');
  globalThis.fetch = () => Promise.reject(new Error('EXTERNAL_FETCH_BLOCKED'));
  const scopes: Record<string, { versions: Record<string, string>; fingerprint: string }> = {};
  for (const packs of [['core'], ['core', 'poetry']] as const) {
    const scope = await resolveContentScope([...packs]);
    if (scope.unavailable.length) fail('MISSING_CONTENT_PACK');
    scopes[packs.join('+')] = { versions: scope.versions, fingerprint: scope.fingerprint };
    // Symmetric one-off index preheat; these terms never enter a measured run.
    await candidatesFor(['学问', '春雨', '礼义'], '检索预热', new Set(), undefined, [], [...packs]);
  }
  const invalid: Record<string, string> = Object.create(null);
  for (const row of message.points) {
    try {
      const request = flowRequestSchema.parse({ ...safeRequest(row.request), requestId: randomUUID() });
      const scope = await resolveContentScope(request.contentPacks);
      if (scope.unavailable.length || !isDeepStrictEqual(scope.packIds, request.contentPacks)) fail('POINT_SCOPE_MISMATCH');
      points.set(row.id, { request, scope, sourceCheck: await checkSource(request, scope) });
    } catch (cause) { invalid[row.id] = codeOf(cause); }
  }
  return { runtime, scopes, invalid, provider: { model: provider.model, endpointSha256: sha(provider.endpoint),
    options: { temperature: .2, maxTokens: 4608, thinking: 'disabled', response: 'json_object', reviewStreaming: true } } };
}

process.on('message', async (message: Message) => {
  if (busy) { process.send?.({ workerError: 'WORKER_BUSY' }); return; }
  busy = true;
  try {
    const response = message.op === 'prepare' ? await prepare(message) : message.op === 'verify' ?
      { unchanged: isDeepStrictEqual(runtime, runtimeIdentity()) } : await run(message.pointId);
    const secret = provider?.key;
    // Credentials are operational inputs only. Redact any unexpected provider echo before IPC.
    const safe = secret ? JSON.parse(JSON.stringify(response, (_, value) => typeof value === 'string' ?
      value.split(secret).join('[REDACTED]') : value)) : response;
    process.send?.(safe);
  } catch (cause) { process.send?.({ workerError: codeOf(cause) }); }
  finally { busy = false; }
});
