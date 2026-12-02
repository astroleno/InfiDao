import { createHash } from 'node:crypto';

export const modelLimit = 4;
export const livePointCount = 16;
export const runLimit = livePointCount * 2 * modelLimit;
export const providerStopStatuses = Object.freeze([401, 402, 403, 429]);
export const sha = value => createHash('sha256').update(value).digest('hex');
const plain = value => !!value && typeof value === 'object' && !Array.isArray(value);
const only = (value, keys) => plain(value) && Object.keys(value).every(key => keys.includes(key));
const integer = value => Number.isSafeInteger(value) && value >= 0;
const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const short = (value, max) => typeof value === 'string' && value.length >= 1 && value.length <= max;
const fail = reason => { throw new Error(reason); };
export const safeCode = (value, fallback) => typeof value === 'string' && /^[A-Z][A-Z_0-9]{1,55}$/.test(value) ? value : fallback;

export function safeRequest(value) {
  if (!only(value, ['op', 'seed', 'contentPacks', 'graph', 'restartFrom', 'selection', 'requestId']) ||
      value.op !== 'open' || value.graph !== undefined && value.graph !== true ||
      value.seed !== undefined && (typeof value.seed !== 'string' || value.seed.length > 120) ||
      !Array.isArray(value.contentPacks) || !['core', 'core,poetry'].includes(value.contentPacks.join(','))) fail('INVALID_POINT_REQUEST');
  if (value.contentPacks.some(pack => typeof pack !== 'string')) fail('INVALID_POINT_REQUEST');
  const request = { op: 'open', contentPacks: [...value.contentPacks], ...(value.seed !== undefined && { seed: value.seed }),
    ...(value.graph === true && { graph: true }) };
  if (value.restartFrom !== undefined || value.selection !== undefined) {
    const a = value.restartFrom, b = value.selection;
    if (!only(a, ['sourceId', 'corpusVersion', 'textHash', 'quoteStart', 'quoteEnd']) ||
        !only(b, ['start', 'end', 'textHash', 'corpusVersion']) ||
        !short(a.sourceId, 100) || !short(a.corpusVersion, 100) || !hash(a.textHash) || b.textHash !== a.textHash ||
        b.corpusVersion !== a.corpusVersion || ![a.quoteStart, a.quoteEnd, b.start, b.end].every(integer) ||
        a.quoteStart >= a.quoteEnd ||
        b.start < a.quoteStart || b.end <= b.start || b.end > a.quoteEnd) fail('INVALID_POINT_SELECTION');
    request.restartFrom = { sourceId: a.sourceId, corpusVersion: a.corpusVersion, textHash: a.textHash,
      quoteStart: a.quoteStart, quoteEnd: a.quoteEnd };
    request.selection = { start: b.start, end: b.end, textHash: b.textHash, corpusVersion: b.corpusVersion };
  } else if (!value.seed?.trim()) fail('EMPTY_SEMANTIC_SEED');
  return request;
}

export function freezeSchedule(input, mode) {
  const rows = Array.isArray(input) ? input : input?.cases ?? input?.points;
  if (!Array.isArray(rows) || !rows.length || rows.length > livePointCount ||
      mode === 'live' && rows.length !== livePointCount) fail('INVALID_POINT_COUNT');
  const seen = new Set(), requests = new Set(), groupCounts = new Map();
  const points = rows.map(row => {
    const id = row?.id;
    if (typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(id) || seen.has(id)) fail('INVALID_POINT_ID');
    seen.add(id);
    const request = safeRequest(row.request);
    const requestSha256 = sha(JSON.stringify(request));
    if (requests.has(requestSha256)) fail('DUPLICATE_POINT_REQUEST');
    requests.add(requestSha256);
    const layer = request.selection ? 'click' : 'open';
    const group = layer + ':' + request.contentPacks.join('+');
    const index = (groupCounts.get(group) ?? 0) + 1;
    groupCounts.set(group, index);
    return { id, layer, group, groupIndex: index, request, requestSha256,
      order: index % 2 === 1 ? ['base', 'candidate'] : ['candidate', 'base'] };
  });
  if (mode === 'live' && (groupCounts.size !== 4 || [...groupCounts.values()].some(count => count !== 4))) {
    fail('INVALID_LIVE_STRATA');
  }
  return points;
}

const list = (value, max, sanitize) => Array.isArray(value)
  ? value.slice(0, max).flatMap(item => { const safe = sanitize(item); return safe === undefined ? [] : [safe]; }) : undefined;
const termList = (value, clean) => list(value, 12, item => short(item, 100) ? clean(item) : undefined);
const cueKeys = ['pack', 'kind', 'text'];
const cuePacks = ['core', 'poetry'];
const cueKinds = ['quote', 'title'];
const maxCueItems = 2;
const maxCueText = 64;
const capturedCueItems = 12;
const jsonType = value => value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;

export function sanitizeCue(value, clean) {
  if (!plain(value) || !cuePacks.includes(value.pack) || !cueKinds.includes(value.kind) ||
      typeof value.text !== 'string' || value.text.length > maxCueText) return undefined;
  return { pack: value.pack, kind: value.kind, text: clean(value.text) };
}

// Inspect the raw array before masking or dropping fields. This is the
// candidate's strict structure check, before scope, text, or history rules.
function describeCue(item) {
  const type = jsonType(item);
  if (!plain(item)) return { type, valid: false, allowedFieldsComplete: false, fields: null, unknownKeyCount: null };
  const fields = Object.fromEntries(cueKeys.map(key => {
    let status = 'valid';
    if (!Object.hasOwn(item, key)) status = 'missing';
    else if (typeof item[key] !== 'string') status = 'wrong_type';
    else if (key === 'pack' && !cuePacks.includes(item.pack) ||
        key === 'kind' && !cueKinds.includes(item.kind)) status = 'invalid_enum';
    else if (key === 'text' && item.text.length > maxCueText) status = 'too_long';
    return [key, status];
  }));
  const unknownKeyCount = Object.keys(item).filter(key => !cueKeys.includes(key)).length;
  return { type, valid: !unknownKeyCount && Object.values(fields).every(status => status === 'valid'),
    allowedFieldsComplete: Object.values(fields).every(status => status !== 'missing'), fields, unknownKeyCount };
}

function describeCues(plan, clean) {
  if (!Object.hasOwn(plan, 'cues')) return { status: 'absent', type: null, arrayLength: null, items: [], replayable: true };
  const raw = plan.cues;
  const type = jsonType(raw);
  if (!Array.isArray(raw)) return { status: 'invalid', type, arrayLength: null, items: [], replayable: false };
  const items = raw.slice(0, capturedCueItems).map(describeCue);
  const valid = raw.length <= maxCueItems && items.every(item => item.valid);
  return { status: valid ? 'valid' : 'invalid', type, arrayLength: raw.length, items,
    replayable: valid && raw.every(item => clean(item.text) === item.text) };
}

export function sanitizePlan(value, clean) {
  if (!plain(value)) return null;
  const fields = {};
  for (const key of ['terms', 'semanticTerms', 'keywords']) {
    const terms = termList(value[key], clean);
    if (terms) fields[key] = terms;
  }
  for (const key of ['focus', 'sense', 'direction']) if (short(value[key], 160)) fields[key] = clean(value[key]);
  if (typeof value.supported === 'boolean') fields.supported = value.supported;
  fields.cueShape = describeCues(value, clean);
  if (Array.isArray(value.cues)) fields.cues = list(value.cues, capturedCueItems, item => sanitizeCue(item, clean));
  return fields;
}
