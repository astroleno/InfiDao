import { createHash, randomUUID } from 'node:crypto';
import { closeSync, fsyncSync, openSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isDeepStrictEqual as equal } from 'node:util';
import classicText from '../shared/flow/classic-text.js';
import codec from '../shared/content/codec.cjs';

export const betaModelCeiling = { routine: 69, maximum: 92 };
export const betaCaps = { session: 23, open: 23, branch: 23 };
export const betaPacing = { postLimit: 8, windowMs: 60_000, postsPerPosition: 2 };
export const stageTimingKeys = ['planMs', 'retrieveMs', 'generateMs', 'reviewToFirstQuoteMs'];
const fixtureUrl = new URL('../docs/qa/flow-blind/2026-11-29-beta-baseline.json', import.meta.url);
const coldOpeningUrl = new URL('../docs/qa/flow-blind/2026-12-14-beta-cold-opening.json', import.meta.url);
const poetryPointUrl = new URL('../docs/qa/flow-blind/2026-11-26-batch2-fixed-points.json', import.meta.url);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const segmenter = new Intl.Segmenter('zh-Hans', { granularity: 'word' });
const lexicalBreaks = text => [...segmenter.segment(text)].map(part => part.index + part.segment.length);
const check = (value, reason) => { if (!value) throw new Error(reason); };

export async function loadBetaPoetry(readCommit) {
  const catalog = JSON.parse(readCommit('data/content-packs/manifest.json'));
  const manifestPath = catalog.poetryManifests?.[0];
  check(/^poetry\/[\w-]+\/manifest\.json$/.test(manifestPath), 'Poetry manifest path is invalid');
  const manifest = JSON.parse(readCommit('data/' + manifestPath));
  const sqlite = process.getBuiltinModule?.('node:sqlite');
  check(sqlite?.DatabaseSync, 'The fixed beta cohort requires Node 22.13+ with SQLite');
  check(manifest.packId === 'poetry' && manifest.shards.length === 16, 'Poetry manifest is invalid');
  const directory = await mkdtemp(join(tmpdir(), 'flow-beta-poetry-'));
  const rows = new Map();
  try {
    for (const shard of manifest.shards) {
      const filename = /^poetry\/[\w-]+\/(shard-[0-9a-f]\.sqlite)$/.exec(shard.path)?.[1];
      check(filename, 'Poetry shard path is invalid');
      const bytes = readCommit('data/' + shard.path);
      check(bytes.length === shard.bytes && sha(bytes) === shard.sha256, 'Poetry shard differs from the release commit');
      const path = join(directory, filename);
      await writeFile(path, bytes, { flag: 'wx', mode: 0o600 });
      const db = new sqlite.DatabaseSync(path, { readOnly: true });
      try {
        const entries = db.prepare('SELECT id, json FROM passages').all();
        check(entries.length === shard.passages, 'Poetry shard inventory differs');
        for (const entry of entries) {
          const row = codec.unpackJSON(entry.json);
          check(entry.id === row.id && !rows.has(row.id) && row.work?.packId === 'poetry' &&
            row.corpusVersion === 'poetry:' + row.work.revision && sha(row.text) === row.textHash, 'Poetry authority row is invalid');
          rows.set(row.id, row);
        }
      } finally {
        db.close();
      }
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
  check(rows.size === manifest.passages, 'Poetry inventory differs');
  return { version: manifest.version, rows };
}

export async function loadBetaCohort(release, coreRows, poetry, fixed = undefined) {
  const { core, poetry: poems } = fixed || JSON.parse(await readFile(fixtureUrl, 'utf8'));
  // Keep the November cohort intact. Its first five words now use curated
  // targets, which skip planning. Use the same recovery path for all 23 cold points.
  if (!fixed) core[0] = JSON.parse(await readFile(coldOpeningUrl, 'utf8'));
  const { cases } = JSON.parse(await readFile(poetryPointUrl, 'utf8'));
  check(core.length === 4 && poems.length === 3 && new Set(core.map(root => root.sourceId)).size === 4 &&
    new Set(poems.map(root => root.sourceId)).size === 3, 'The beta cohort requires four distinct core passages and three poems');
  const cohort = [];
  for (const [pack, roots, authority] of [['core', core, coreRows], ['poetry', poems, poetry.rows]]) {
    for (const [index, root] of roots.entries()) {
      const { prepare, sourceId, corpusVersion, textHash, quoteStart, quoteEnd, quote, points } = root;
      const row = authority.get(sourceId);
      check(row && corpusVersion === (pack === 'core' ? release.corpusVersion : row.corpusVersion) &&
        sha(row.text) === textHash && row.text.slice(quoteStart, quoteEnd) === quote && quote.length >= 2 && quote.length <= 80 &&
        Number.isInteger(quoteStart) && quoteStart >= 0 && Number.isInteger(quoteEnd) && quoteEnd <= row.text.length,
      'Invalid frozen beta parent ' + sourceId);
      const ordinaryOpen = !!fixed && pack === 'core' && index === 0 && sourceId === 'rysxguji-daxue-1-2';
      check(prepare === (ordinaryOpen ? 'public-default-open' : 'restore-expired-reading') &&
        points.length === (pack === 'core' ? 5 : 1), 'Invalid cohort preparation or size');
      if (pack === 'poetry') {
        const prior = cases.find(item => item.id === points[0].id)?.point;
        check(prior && equal([sourceId, corpusVersion, textHash, quoteStart, quoteEnd, quote],
          [prior.sourceId, prior.corpusVersion, prior.textHash, prior.start, prior.end, prior.text]) && row.text === prior.passage &&
          points[0].start >= prior.tokenStart && points[0].end <= prior.tokenEnd, 'Poetry position differs from the P1–P3 authority');
      }
      const frame = { fullText: row.text, corpusVersion, textHash, quoteStart, quoteEnd, quote, lexicalBreaks: lexicalBreaks(row.text) };
      const buttons = classicText.classicSpans(frame).filter(part => part.anchorId);
      const versions = { core: release.corpusVersion, ...(pack === 'poetry' ? { poetry: poetry.version } : {}) };
      const packs = Object.keys(versions);
      for (const point of points) {
        const { id, start, end, word } = point;
        const buttonIndex = buttons.findIndex(part => part.text === word && part.selection.start === start && part.selection.end === end);
        check(start >= quoteStart && end <= quoteEnd && buttonIndex !== -1 && row.text.slice(start, end) === word,
          'Invalid frozen UTF-16 word position ' + id);
        cohort.push({ id, pack, build: release.commit, prepare, wireOperation: ordinaryOpen ? 'branch' : 'open/restartFrom',
          packs, versions, sourceId, quoteStart, quoteEnd, quote, word, buttonIndex, selection: buttons[buttonIndex].selection });
      }
    }
  }
  check(equal(cohort.map(item => item.id), [...Array.from({ length: 20 }, (_, i) => 'C' + String(i + 1).padStart(2, '0')), 'P1', 'P2', 'P3']) &&
    new Set(cohort.filter(item => item.pack === 'core').map(item => item.word)).size === 20, 'Duplicate or missing beta point');
  return cohort;
}

export function betaScopeMatches(scope, word) {
  return equal(scope?.packIds, word.packs) && equal(scope?.versions, word.versions) && equal(scope?.unavailable, []) &&
    scope.fingerprint === sha(JSON.stringify(word.versions)).slice(0, 24);
}

export function betaParentMatches(parent, word) {
  return parent?.ready === true && parent.sourceId === word.sourceId && parent.corpusVersion === word.selection.corpusVersion &&
    parent.textHash === word.selection.textHash && sha(parent.fullText) === parent.textHash && parent.quoteStart === word.quoteStart &&
    parent.quoteEnd === word.quoteEnd && parent.quote === word.quote && parent.fullText.slice(word.quoteStart, word.quoteEnd) === word.quote &&
    classicText.resolveSelection(parent, word.selection)?.text === word.word && !parent.anchors.some(anchor => anchor.surface === 'quote' &&
      parent.quoteStart + anchor.start === word.selection.start && parent.quoteStart + anchor.end === word.selection.end);
}

export function betaSnapshot(word, row) {
  const id = randomUUID();
  const frame = { id, ordinal: 1, sourceId: word.sourceId, source: row.source, chapterLabel: row.chapter,
    corpusVersion: word.selection.corpusVersion, textHash: word.selection.textHash, fullText: row.text,
    quote: word.quote, quoteStart: word.quoteStart, quoteEnd: word.quoteEnd, lexicalBreaks: lexicalBreaks(row.text),
    ...(row.work ? { work: row.work } : {}), meaning: '', reflection: '', reflectionSpans: [], anchors: [], provenance: 'curated', ready: true };
  const now = Date.now();
  return { pathId: randomUUID(), chain: { chainId: randomUUID(), version: 'beta-restored-source', kind: 'remote', graph: true,
    seed: '', seedOrigin: 'example', focus: '', parentChainId: null, entry: null, frames: [frame], cursor: null, exhausted: true,
    contentScope: { packIds: word.packs, versions: word.versions, unavailable: [], fingerprint: sha(JSON.stringify(word.versions)).slice(0, 24) } },
    parentPathId: null, sourceLabel: '已读经文', completion: 'complete', createdAt: now, updatedAt: now,
    snapshot: { position: 0, rowOffset: 0, ambientPhase: 0, paused: true, sourceOpen: false, readingPositions: {}, ribbon: null,
      version: 1, activeFrameId: id } };
}

export async function preloadBetaSnapshot(page, url, record, packs) {
  // Serve a blank, same-origin document entirely inside Chromium. The next
  // navigation runs the released app and restores the ordinary reading path.
  await page.route(url, route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>QA storage</title>' }), { times: 1 });
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.evaluate(async ({ record, packs }) => {
    if (packs.includes('poetry')) localStorage.setItem('infidao:content-packs:v1', 'poetry');
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('infidao-flow-reader', 4);
      request.onupgradeneeded = () => {
        const db = request.result;
        db.createObjectStore('paths', { keyPath: 'pathId' });
        db.createObjectStore('notes', { keyPath: 'id' });
        db.createObjectStore('meta');
        db.createObjectStore('graphNodes', { keyPath: 'id' }).createIndex('kind', 'kind');
        const edges = db.createObjectStore('graphEdges', { keyPath: 'id' });
        edges.createIndex('fromNodeId', 'fromNodeId');
        edges.createIndex('toNodeId', 'toNodeId');
        const visits = db.createObjectStore('graphVisits', { keyPath: 'id' });
        visits.createIndex('pathId', 'pathId');
        visits.createIndex('nodeId', 'nodeId');
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      await new Promise((resolve, reject) => {
        const tx = db.transaction(['paths', 'meta'], 'readwrite');
        tx.objectStore('paths').add(record);
        tx.objectStore('meta').put(record.pathId, 'latest');
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
  }, { record, packs });
}

export function sourceRestartFor(word) {
  return { sourceId: word.sourceId, corpusVersion: word.selection.corpusVersion, textHash: word.selection.textHash,
    quoteStart: word.quoteStart, quoteEnd: word.quoteEnd };
}

export const betaServiceError = (code, status) => code !== 'RELATION_UNVERIFIED' && (typeof code === 'string' || status !== 200);

export function claimBetaOwner(claims, position, token) {
  // Session identity is the UUID before the expiry and MAC. The service
  // authenticates the cookie. The probe only checks owner isolation.
  const owner = /^([0-9a-f-]{36})\.[0-9]{10,12}\.[A-Za-z0-9_-]{43}$/.exec(token)?.[1];
  if (!owner) return 'invalid';
  const key = sha(owner);
  if (claims.has(position)) return claims.get(position) === key ? 'accepted' : 'changed';
  if ([...claims.values()].includes(key)) return 'duplicate';
  claims.set(position, key);
  return 'accepted';
}

export function betaPaceDelay(timestamps, now) {
  const activePosts = timestamps.filter(at => at > now - betaPacing.windowMs);
  const firstToExpire = activePosts.at(-(betaPacing.postLimit - betaPacing.postsPerPosition + 1));
  return firstToExpire === undefined ? 0 : firstToExpire + betaPacing.windowMs - now + 25;
}

const stats = values => {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return { n: sorted.length, p50: sorted.length ? (sorted[middle] + sorted[Math.floor((sorted.length - 1) / 2)]) / 2 : null,
    max: sorted.at(-1) ?? null };
};

export function summarizeBeta(report) {
  const attempts = new Map(report.attempts.map(item => [item.position, item]));
  const cases = report.cohort.map(word => {
    const attempt = attempts.get(word.id);
    const dispatch = report.dispatches?.[word.id];
    const measured = attempt?.sent || dispatch?.some(item => ['word_branch', 'source_restart'].includes(item.role));
    const outcome = !measured ? 'not_attempted' : attempt?.outcome && attempt.outcome !== 'not_attempted' ? attempt.outcome : 'unverified';
    return { id: word.id, pack: word.pack, wireOperation: word.wireOperation,
      outcome, attempt, dispatch,
      reason: attempt?.interrupted || report.roots[word.id]?.reason || undefined };
  });
  const measure = group => {
    const eligible = group.filter(item => item.outcome === 'pass');
    const timings = fn => stats(eligible.map(item => fn(item.attempt)));
    const haveStageTiming = attempt => attempt?.stageTiming?.status === 'valid' && stageTimingKeys.every(key => Number.isFinite(attempt.stageTiming.ms[key]));
    return { denominator: group.length, attempted: group.filter(item => item.outcome !== 'not_attempted').length,
      outcomes: Object.fromEntries(['pass', 'relation_failure', 'service_error', 'unverified', 'not_attempted'].map(outcome =>
        [outcome, group.filter(item => item.outcome === outcome).length])),
      rawReadableMs: timings(item => item.ms?.rawReadable), normalizedReadableMs: timings(item => item.ms?.normalizedReadable),
      missingArrivalEvidence: eligible.filter(item => !Number.isFinite(item.attempt.ms?.normalizedReadable)).map(item => item.id),
      missingStageMetadata: group.filter(item => ['pass', 'relation_failure'].includes(item.outcome) && item.attempt.stageTiming?.status !== 'valid').map(item => item.id),
      incompleteSuccessfulStages: eligible.filter(item => !haveStageTiming(item.attempt)).map(item => item.id),
      phases: Object.fromEntries(stageTimingKeys.map(key => [key, timings(item => item.stageTiming?.ms?.[key])])),
      arrivals: Object.fromEntries(['auto', 'manual', 'already-readable'].map(mode =>
        [mode, eligible.filter(item => item.attempt.arrivalMode === mode).length])) };
  };
  const core = measure(cases.filter(item => item.pack === 'core'));
  // Report checked editorial quotations separately. They skip planning and
  // cannot supply evidence for a cold model answer in the frozen cohort.
  const editorial = cases.filter(item => item.attempt?.sent && item.attempt.route === 'editorial');
  const poetry = measure(cases.filter(item => item.pack === 'poetry'));
  const branches = measure(cases.filter(item => item.wireOperation === 'branch'));
  const coreRestarts = measure(cases.filter(item => item.pack === 'core' && item.wireOperation === 'open/restartFrom'));
  const preparationServiceErrors = cases.filter(item => report.roots[item.id]?.serviceError ||
    item.outcome === 'not_attempted' && item.attempt?.outcome === 'service_error').length;
  const serviceErrors = core.outcomes.service_error + poetry.outcomes.service_error + preparationServiceErrors;
  const timing = core.normalizedReadableMs;
  const missingEvidence = core.outcomes.unverified + poetry.outcomes.unverified ||
    [core, poetry].some(group => group.missingArrivalEvidence.length || group.missingStageMetadata.length || group.incompleteSuccessfulStages.length);
  const checks = { fullyAttempted: core.attempted === 20 && poetry.attempted === 3, completeEvidence: !missingEvidence,
    corePasses: core.outcomes.pass >= 16, coreP50: timing.p50 !== null && timing.p50 <= 5500,
    coreMax: timing.max !== null && timing.max <= 9000, noServiceErrors: serviceErrors === 0 };
  return { gate: !checks.fullyAttempted || !checks.completeEvidence ? 'incomplete' : Object.values(checks).every(Boolean) ? 'pass' : 'fail',
    checks, serviceErrors, preparationServiceErrors, core, poetry, branches, coreRestarts,
    editorial: { positions: editorial.map(item => item.id),
      firstQuoteMs: stats(editorial.map(item => item.attempt.ms?.firstQuote)),
      normalizedReadableMs: stats(editorial.map(item => item.attempt.ms?.normalizedReadable)) },
    cases: cases.map(({ attempt: _attempt, ...item }) => item) };
}

const pick = (object, keys) => object && Object.fromEntries(keys.filter(key => Object.hasOwn(object, key)).map(key => [key, object[key]]));
const describeFrame = frame => pick(frame, ['sourceId', 'source', 'chapter', 'corpusVersion', 'textHash', 'start', 'end', 'quote']);
const describeStages = timing => timing && { status: timing.status, ms: pick(timing.ms, stageTimingKeys) };
const describePoint = point => pick(point, ['x', 'y']);
const wireStates = ['in_flight', 'released', 'dispatch_uncertain'];

export function betaEvidence(report) {
  const roots = Object.fromEntries((report.cohort || []).filter(word => report.roots[word.id]).map(({ id }) => {
    const root = report.roots[id];
    return [id, { ...pick(root, ['preparation', 'sessionStatus', 'status', 'error', 'serviceError', 'reason', 'ready', 'sent', 'reflectionSha256']),
      blank: describePoint(root.blank), stageTiming: describeStages(root.stageTiming) }];
  }));
  const attempts = report.attempts.map(attempt => ({ ...pick(attempt, ['position', 'root', 'word', 'expectedRoute', 'wireOperation', 'sent', 'trustedWord',
    'trustedGo', 'status', 'relation', 'route', 'error', 'checkedCorpus', 'firstEvent', 'arrivalMode', 'outcome', 'interrupted', 'screenshot']),
  first: describeFrame(attempt.first), final: describeFrame(attempt.final), stageTiming: describeStages(attempt.stageTiming),
  selection: pick(attempt.selection, ['start', 'end', 'textHash', 'corpusVersion']),
  expirationCheck: pick(attempt.expirationCheck, ['sent', 'status', 'code', 'verified']), trustedMouse: describePoint(attempt.trustedMouse),
  geometry: attempt.geometry && { ...pick(attempt.geometry, ['ink', 'obstructed', 'hintVisible', 'hintObstructed', 'edges']),
    bounds: pick(attempt.geometry.bounds, ['top', 'bottom', 'left', 'right']), glyphs: pick(attempt.geometry.glyphs, ['count', 'visible']) },
  events: attempt.events?.filter(event => ['head', 'progress', 'frame', 'done', 'error'].includes(event)),
  ms: pick(attempt.ms, ['request', 'firstQuote', 'goAvailable', 'go', 'rawReadable', 'readableConfirmed',
    'frame', 'done', 'goDwell', 'readableMinusGoDwell', 'normalizedReadable']) }));
  const dispatches = Object.fromEntries((report.cohort || []).filter(word => report.dispatches?.[word.id]).map(({ id }) =>
    [id, report.dispatches[id].filter(item => wireStates.includes(item.state))
      .map(item => pick(item, ['operation', 'role', 'state', 'at', 'releasedAt']))]));
  const summary = report.cohort ? summarizeBeta({ cohort: report.cohort, roots, attempts, dispatches }) : { gate: 'incomplete' };
  if (!report.finished || report.interruption) summary.gate = 'incomplete';
  return { schemaVersion: 1, mode: 'live', beta: true, browser: 'headless-chromium',
    ...pick(report, ['started', 'finished', 'stop', 'interruption', 'activePosition', 'cohortSha256']),
    modelCalls: pick(report.modelCalls, ['routine', 'maximum']), pacing: pick(report.pacing, ['postLimit', 'windowMs', 'postsPerPosition']),
    contentPacks: report.contentPacks && Object.fromEntries(['core', 'poetry'].map(pack =>
      [pack, pick(report.contentPacks[pack], ['available', 'version'])])),
    viewport: pick(report.viewport, ['width', 'height', 'dpr']), caps: pick(report.caps, ['session', 'open', 'branch']),
    sent: pick(report.sent, ['session', 'open', 'branch']), blocked: pick(report.blocked, ['interrupted', 'other', 'invalidBody',
      'closed', 'session', 'prefetch', 'unpermittedFlow', 'untrustedWord', 'expirationUnverified', 'owner', 'cap', 'evidence']),
    release: pick(report.release, ['id', 'commit', 'entry', 'manifestUrl', 'codeSha256', 'entrySha256', 'fontSha256',
      'corpusVersion', 'corpusSha256', 'classicalDisplaySha256']), distinctOwners: report.ownerClaims?.size ?? 0,
    roots, attempts, summary };
}

export function writeBetaEvidence(directory, name, document) {
  const path = join(directory, name);
  const temporary = `${path}.${randomUUID()}.tmp`;
  const fd = openSync(temporary, 'wx', 0o600);
  try {
    try {
      writeFileSync(fd, JSON.stringify(document, null, 2) + '\n');
      fsyncSync(fd);
    } finally { closeSync(fd); }
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}

export function handleBetaInterrupt(report, closeBrowser, timeoutMs = 2500) {
  const handlers = new Map();
  const controller = new AbortController();
  let stopping = false;
  for (const [signal, status] of [['SIGINT', 130], ['SIGTERM', 143]]) {
    const handler = () => {
      if (stopping) return;
      stopping = true;
      report.interruption = signal;
      report.stop ??= 'Operator interrupted sampling';
      report.finished = new Date().toISOString();
      controller.abort();
      const deadline = setTimeout(() => process.exit(status), timeoutMs);
      const path = join(report.output, 'result.json');
      const temporary = `${path}.${randomUUID()}.tmp`;
      const save = async () => {
        try {
          await writeFile(temporary, JSON.stringify(betaEvidence(report), null, 2) + '\n', { flag: 'wx', mode: 0o600, flush: true });
          await rename(temporary, path);
          console.log('Saved interrupted evidence ' + path);
        } catch {
          console.error('Interrupted evidence could not be written. Retained the previous checkpoint.');
        } finally { await rm(temporary, { force: true }); }
      };
      Promise.allSettled([save(), Promise.resolve().then(closeBrowser)]).finally(() => {
        clearTimeout(deadline);
        process.exit(status);
      });
    };
    handlers.set(signal, handler);
    process.on(signal, handler);
  }
  return { signal: controller.signal, dispose: () => {
    if (!stopping) for (const [signal, handler] of handlers) process.off(signal, handler);
  } };
}
