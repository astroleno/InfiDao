import { fork } from 'node:child_process';
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, realpathSync, statSync, writeSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { freezeSchedule, modelLimit, providerStopStatuses, runLimit, safeCode, sha } from './pair-format.mjs';

const directory = dirname(fileURLToPath(import.meta.url));
const providerVars = ['FLOW_API_KEY', 'FLOW_BASE_URL', 'FLOW_MODEL', 'DEEPSEEK_API_KEY', 'DEEPSEEK_BASE_URL',
  'LLM_MODEL_SECONDARY', 'LLM_API_KEY_SECONDARY', 'LLM_BASE_URL_SECONDARY'];
const transient = ['PATH', 'HOME', 'TMPDIR', 'TMP', 'TEMP', 'LANG', 'TZ'];

function makeWorker(root, mode, arm) {
  const env = Object.fromEntries([...transient, ...providerVars]
    .filter(key => process.env[key] !== undefined && (mode === 'live' || !providerVars.includes(key)))
    .map(key => [key, process.env[key]]));
  env.TSX_TSCONFIG_PATH = resolve(root, 'tsconfig.json');
  env.NODE_NO_WARNINGS = '1';
  const loader = resolve(root, 'node_modules/tsx/dist');
  const child = fork(resolve(directory, 'worker.ts'), [], { cwd: root, env,
    execArgv: ['--require', resolve(loader, 'preflight.cjs'), '--import', pathToFileURL(resolve(loader, 'loader.mjs')).href],
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  child.on('error', () => {});
  const exchange = (message, timeoutMs) => new Promise((ok, reject) => {
    const cleanup = () => {
      clearTimeout(deadline);
      child.off('message', onMessage);
      child.off('exit', onExit);
      child.off('error', onExit);
    };
    const onExit = () => { cleanup(); reject(new Error('WORKER_EXIT')); };
    const onMessage = reply => {
      cleanup();
      if (typeof reply?.workerError === 'string') reject(new Error(safeCode(reply.workerError, 'WORKER_ERROR')));
      else ok(reply);
    };
    const deadline = setTimeout(() => {
      cleanup();
      child.kill('SIGKILL');
      reject(new Error('WORKER_TIMEOUT'));
    }, timeoutMs);
    child.once('message', onMessage);
    child.once('exit', onExit);
    child.once('error', onExit);
    if (!child.connected) return onExit();
    child.send({ ...message, mode, arm }, error => { if (error) onExit(); });
  });
  return { exchange, close: () => { if (child.exitCode === null && !child.signalCode) child.kill('SIGTERM'); } };
}

const emptyEvidence = { sourceCheck: null, snapshot: null, delivery: null, timings: null, planning: null, calls: null,
  terminal: null, events: [], firstQuoteVerified: null, windowAudit: null };

async function main() {
  const { values } = parseArgs({ options: { points: { type: 'string' }, output: { type: 'string' }, 'env-file': { type: 'string' },
    base: { type: 'string' }, candidate: { type: 'string' }, live: { type: 'boolean' }, mock: { type: 'boolean' }, help: { type: 'boolean' } } });
  if (values.help) {
    console.log('Node v22.22.0 paired.mjs --base <checkout> --candidate <checkout> --points <frozen JSON> --output <new directory> (--mock|--live) [--env-file <path>]');
    return;
  }
  if (process.version !== 'v22.22.0') throw new Error('NODE_22_22_0_REQUIRED');
  if (!values.base || !values.candidate || !values.points || !values.output ||
      Boolean(values.live) === Boolean(values.mock) || values.mock && values['env-file']) throw new Error('INVALID_OPTIONS');
  if (statSync(values.points).size > 1024 * 1024) throw new Error('INPUT_TOO_LARGE');
  const bytes = readFileSync(values.points);
  const mode = values.live ? 'live' : 'mock';
  const points = freezeSchedule(JSON.parse(bytes), mode);
  if (values['env-file']) {
    try { process.loadEnvFile(resolve(values['env-file'])); }
    catch { throw new Error('ENV_FILE_UNAVAILABLE'); }
  }
  const roots = { base: realpathSync(values.base), candidate: realpathSync(values.candidate) };
  if (roots.base === roots.candidate) throw new Error('CHECKOUTS_NOT_DISTINCT');
  const output = resolve(values.output);
  mkdirSync(output, { mode: 0o700 });
  const path = resolve(output, 'evidence.jsonl');
  const file = openSync(path, 'wx', 0o600);
  const log = row => { writeSync(file, JSON.stringify(row) + '\n'); fsyncSync(file); };
  const slots = points.flatMap(point => point.order.map(arm => ({ point, arm })));
  let stop, interrupted, sent = 0, unknownSlots = 0, dispatched = 0, settled = 0;
  const workers = {};
  const interrupt = signal => {
    interrupted = signal;
    stop ??= 'INTERRUPTED';
    Object.values(workers).forEach(worker => worker.close());
  };
  process.on('SIGINT', interrupt.bind(null, 'SIGINT'));
  process.on('SIGTERM', interrupt.bind(null, 'SIGTERM'));
  const label = ({ point, arm }) => ({ pointId: point.id, arm, layer: point.layer, group: point.group,
    groupIndex: point.groupIndex, order: point.order, requestSha256: point.requestSha256 });
  log({ type: 'manifest', mode, node: process.version, inputSha256: sha(bytes), modelLimit, runLimit,
    scheduled: slots.map(label), timingScope: 'local service event emission; no network-to-browser or paint timings' });
  try {
    workers.base = makeWorker(roots.base, mode, 'base');
    workers.candidate = makeWorker(roots.candidate, mode, 'candidate');
    const prepare = { op: 'prepare', points: points.map(({ id, request }) => ({ id, request })) };
    const [base, candidate] = await Promise.all([workers.base.exchange(prepare, 45000), workers.candidate.exchange(prepare, 45000)]);
    if (!isDeepStrictEqual(base.provider, candidate.provider)) throw new Error('PROVIDER_OPTIONS_DIFFER');
    if (!isDeepStrictEqual(base.scopes, candidate.scopes) || base.runtime.corpusSha256 !== candidate.runtime.corpusSha256) throw new Error('CORPUS_SCOPE_MISMATCH');
    if (base.runtime.dependencyLockSha256 !== candidate.runtime.dependencyLockSha256) throw new Error('DEPENDENCY_LOCK_MISMATCH');
    log({ type: 'preflight', base, candidate });
    for (const slot of slots) {
      if (stop) break;
      const { point, arm } = slot;
      const invalid = base.invalid[point.id] ?? candidate.invalid[point.id];
      if (invalid) {
        log({ type: 'result', ...label(slot), status: 'error', error: { code: invalid }, ...emptyEvidence });
        settled++;
        continue;
      }
      if ((dispatched + 1) * modelLimit > runLimit) { stop = 'RUN_LIMIT'; break; }
      log({ type: 'started', ...label(slot), at: new Date().toISOString(), maxCalls: modelLimit });
      dispatched++;
      let row;
      try {
        row = await workers[arm].exchange({ op: 'run', pointId: point.id }, 100000);
        if (row.pointId !== point.id || row.arm !== arm || !Number.isSafeInteger(row.calls?.sent) || row.calls.sent > modelLimit || row.calls.sent < 0) {
          throw new Error('WORKER_PROTOCOL_ERROR');
        }
        if (mode === 'live') sent += row.calls.sent;
        if (row.calls.receipts.some(receipt => providerStopStatuses.includes(receipt.httpStatus))) stop ??= 'PROVIDER_STOP';
      } catch (error) {
        unknownSlots++;
        stop ??= safeCode(error.message, 'WORKER_ERROR');
        row = { status: 'error', error: { code: stop }, ...emptyEvidence };
      }
      log({ ...row, type: 'result', ...label(slot) });
      settled++;
    }
    if (!stop) {
      const verified = await Promise.all(Object.values(workers).map(worker => worker.exchange({ op: 'verify' }, 15000)));
      if (verified.some(row => !row.unchanged)) stop = 'RUNTIME_CHANGED';
      log({ type: 'postflight', verified });
    }
  } catch (error) {
    stop ??= safeCode(error.message, 'HARNESS_ERROR');
  } finally {
    Object.values(workers).forEach(worker => worker.close());
    for (const slot of slots.slice(settled)) log({ type: 'result', ...label(slot), status: 'not_attempted',
      error: { code: stop ?? 'NOT_RUN' }, ...emptyEvidence });
    log({ type: 'summary', measuredSlots: dispatched, resultRows: slots.length, knownProviderRequests: sent,
      upperBoundProviderRequests: mode === 'live' ? sent + unknownSlots * modelLimit : 0, stop: stop ?? null, interruption: interrupted ?? null });
    closeSync(file);
    console.log('Evidence saved at ' + path);
    process.exitCode = interrupted === 'SIGINT' ? 130 : interrupted === 'SIGTERM' ? 143 : stop ? 1 : 0;
  }
}

main().catch(error => { console.error(safeCode(error.message, 'HARNESS_ERROR')); process.exitCode = 1; });
