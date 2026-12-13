type FontAsset = { id: string; file: string; bytes: number; sha256: string };
type FontShard = FontAsset & { characters: string };
type FontManifest = { schemaVersion?: number; version: string; shards: FontShard[]; unsupported?: string; baseCharacters?: string; baseFonts?: Array<FontAsset & { family: string }> };
type FontReady = { version: string; family: string; families: string[]; characters: string };
export type FontProgress = { phase: 'manifest' | 'fonts' | 'ready'; loaded: number; total: number };
import { FLOW_RELEASE } from './release.generated';
import { FLOW_GLYPHS_READY, FLOW_FONT_BASE, FLOW_FONT_CDN_BASE, FLOW_FONT_LOCAL_BASE } from './font-assets';

const { installFont, hasGlyph, installBaseFonts } = require('./glyph-outline') as {
  installFont: (id: string, characters: string, data: ArrayBuffer) => void;
  hasGlyph: (char: string) => boolean;
  installBaseFonts: (data: ArrayBuffer[], characters: string) => void;
};

// Head, progress, completion and history often prepare the same quotation.
// Build coverage once per immutable manifest, keeping shard order intact.
const coverage = new WeakMap<FontManifest, { supported: Set<string>; shards: Map<string, FontShard[]>; subset: string | undefined }>();
function manifestCoverage(manifest: FontManifest) {
  const existing = coverage.get(manifest);
  if (existing) return existing;
  const base = new Set(manifest.baseCharacters || '');
  const supported = new Set(base), shards = new Map<string, FontShard[]>();
  // Disjoint unicode ranges can share one CSS family. Keep the ordered
  // fallback list for older manifests and overlapping editions.
  let disjoint = manifest.schemaVersion === 2 && /^[a-z0-9-]+$/i.test(manifest.version);
  for (const shard of manifest.shards) for (const char of shard.characters) {
    if (supported.has(char)) disjoint = false;
    if (base.has(char)) continue;
    supported.add(char);
    const group = shards.get(char);
    if (group) group.push(shard);
    else shards.set(char, [shard]);
  }
  const index = { supported, shards, subset: disjoint && shards.size ? `InfiDao-Subset-${manifest.version}` : undefined };
  coverage.set(manifest, index);
  return index;
}

const manifests = new Map<string, Promise<{ manifest: FontManifest; baseUrl: string }>>();
const loadedFaces = new Map<string, Promise<FontFace>>();
const installedFaces = new Set<string>();
const loadedShards = new Map<string, Promise<ArrayBuffer>>();
const loadedBases = new Map<string, Promise<string[]>>();
const localBase = FLOW_FONT_LOCAL_BASE;
const cdnBase = FLOW_FONT_CDN_BASE;
const preferredBase = FLOW_FONT_BASE;
const systemSerif = ['"Songti TC"', '"Noto Serif CJK TC"', 'serif'];
const lineControl = /^[\r\n\t]$/u;
let activeDownloads = 0;
const downloadQueue: Array<() => void> = [];
const ASSET_TIMEOUT_MS = 8_000;

// Include body consumption in the deadline: receiving headers alone does not
// mean a font has arrived. A stalled CDN must release its download slot.
async function fetchAsset<T>(url: string, read: (response: Response) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ASSET_TIMEOUT_MS);
  try {
    return await read(await fetch(url, { cache: 'force-cache', signal: controller.signal }));
  } catch (error) {
    if (controller.signal.aborted) throw new Error('FONT_TIMEOUT');
    throw error;
  } finally { clearTimeout(timer); }
}

// Bound total shard downloads across simultaneous chain preparations, not only
// within one caller. The promise cache still deduplicates the same shard.
function download<T>(work: () => Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const run = () => {
      activeDownloads++;
      void Promise.resolve().then(work).then(resolve, reject).finally(() => {
        activeDownloads--;
        downloadQueue.shift()?.();
      });
    };
    if (activeDownloads < 3) run();
    else downloadQueue.push(run);
  });
}

function hex(bytes: ArrayBuffer): string {
  return Array.from(new Uint8Array(bytes), value => value.toString(16).padStart(2, '0')).join('');
}

async function loadManifest(baseUrl: string): Promise<{ manifest: FontManifest; baseUrl: string }> {
  if (!manifests.has(baseUrl)) {
    const pending = fetchAsset(`${baseUrl}/manifest.json`, async response => {
        if (!response.ok) throw new Error('FONT_MANIFEST_UNAVAILABLE');
        const pinned = baseUrl === localBase || baseUrl === cdnBase;
        let manifest: FontManifest;
        if (pinned) {
          const bytes = await response.arrayBuffer();
          if (!globalThis.crypto?.subtle) throw new Error('FONT_INTEGRITY_UNAVAILABLE');
          const hash = hex(await crypto.subtle.digest('SHA-256', bytes));
          if (hash !== FLOW_RELEASE.fontManifestSha256) throw new Error('FONT_MANIFEST_INTEGRITY');
          manifest = JSON.parse(new TextDecoder().decode(bytes)) as FontManifest;
          if (manifest.version !== FLOW_RELEASE.fontVersion) throw new Error('FONT_VERSION_CHANGED');
        } else {
          manifest = await response.json() as FontManifest;
        }
        return { manifest, baseUrl };
      }).catch(error => {
        manifests.delete(baseUrl);
        if (baseUrl === cdnBase && cdnBase !== localBase) return loadManifest(localBase);
        throw error;
      });
    manifests.set(baseUrl, pending);
  }
  return manifests.get(baseUrl)!;
}

async function loadFace(family: string, data: ArrayBuffer, characters?: string, key = family): Promise<FontFace> {
  if (loadedFaces.has(key)) return loadedFaces.get(key)!;
  const pending = (async () => {
    const descriptors: FontFaceDescriptors = { style: 'normal', weight: '400' };
    if (characters) descriptors.unicodeRange = Array.from(characters, char => `U+${char.codePointAt(0)!.toString(16)}`).join(',');
    const face = new FontFace(family, data, descriptors);
    await face.load();
    return face;
  })();
  loadedFaces.set(key, pending);
  pending.catch(() => loadedFaces.delete(key));
  return pending;
}

function installFace(key: string, face: FontFace) {
  if (installedFaces.has(key)) return false;
  document.fonts.add(face);
  installedFaces.add(key);
  return true;
}

// Loading one face at a time would invalidate native layout and the full
// glyph atlas on every network completion. Commit ready ranges together.
// A slow or failed download must not hold the other verified faces hostage.
async function prepareShards(needed: FontShard[], baseUrl: string, subset: string | undefined) {
  const ready = new Map<string, { face: FontFace; characters: string }>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    clearTimeout(timer);
    timer = undefined;
    let added = '';
    for (const [key, { face, characters }] of ready) {
      if (installFace(key, face)) added += characters;
    }
    ready.clear();
    if (subset && added) document.dispatchEvent(new CustomEvent(FLOW_GLYPHS_READY, { detail: added }));
  };
  const tasks = needed.map(async shard => {
    const key = `InfiDao-${shard.id}-${shard.sha256}`;
    const buffer = await loadFontAsset(shard, baseUrl);
    const face = await loadFace(subset ?? key, buffer, shard.characters, key);
    installFont(key, shard.characters, buffer);
    if (!installedFaces.has(key)) {
      ready.set(key, { face, characters: shard.characters });
      timer ??= setTimeout(flush, 160);
    }
    return subset ?? key;
  });
  const results = await Promise.allSettled(tasks);
  flush();
  return results.map(result => {
    if (result.status === 'rejected') throw result.reason;
    return result.value;
  });
}

function loadFontAsset(asset: FontAsset, baseUrl: string): Promise<ArrayBuffer> {
  const key = `${baseUrl}/${asset.file}:${asset.sha256}:${asset.bytes}`;
  if (!loadedShards.has(key)) {
    const pending = download(async () => {
      const locations = baseUrl === cdnBase && cdnBase !== localBase ? [baseUrl, localBase] : [baseUrl];
      let failure: unknown;
      for (const location of locations) try {
        const buffer = await fetchAsset(`${location}/${asset.file}`, async response => {
          if (!response.ok) throw new Error('FONT_UNAVAILABLE');
          return response.arrayBuffer();
        });
        if (buffer.byteLength !== asset.bytes) throw new Error('FONT_INCOMPLETE');
        if (!globalThis.crypto?.subtle) throw new Error('FONT_INTEGRITY_UNAVAILABLE');
        const digest = await crypto.subtle.digest('SHA-256', buffer);
        if (hex(digest) !== asset.sha256) throw new Error('FONT_INTEGRITY');
        return buffer;
      } catch (error) { failure = error; }
      throw failure;
    }).catch(error => { loadedShards.delete(key); throw error; });
    loadedShards.set(key, pending);
  }
  return loadedShards.get(key)!;
}

function publishAvailableFaces(manifest: FontManifest) {
  // Late work for a previous chain may add faces, but must never remove faces
  // used by the current quotation or by an expanded source paragraph.
  const { subset } = manifestCoverage(manifest);
  const available = (manifest.baseFonts || []).map(font => font.family).filter(name => installedFaces.has(name));
  if (subset) available.push(subset);
  else available.push(...manifest.shards.map(shard => `InfiDao-${shard.id}-${shard.sha256}`).filter(name => installedFaces.has(name)));
  const value = [...available.map(name => `"${name}"`), ...systemSerif].join(', ');
  const style = document.documentElement.style;
  if (style.getPropertyValue('--flow-classic-family') !== value) style.setProperty('--flow-classic-family', value);
}

function prepareBaseFonts(manifest: FontManifest, baseUrl: string): Promise<string[]> {
  const fonts = manifest.baseFonts || [];
  if (!fonts.length) return Promise.resolve([]);
  const key = manifest.version;
  if (!loadedBases.has(key)) {
    const pending = (async () => {
      const buffers = await Promise.all(fonts.map(async (font, index) => {
        const data = await loadFontAsset(font, baseUrl);
        installFace(font.family, await loadFace(font.family, data));
        // The opening can already use Kangxi. A slow supplementary face or
        // a rare glyph several paragraphs away must not hold up the first line.
        if (index === 0) publishAvailableFaces(manifest);
        return data;
      }));
      // CSS and the outline registry both try the manifest's base faces in order.
      installBaseFonts(buffers, manifest.baseCharacters || '');
      if (fonts.length > 1) publishAvailableFaces(manifest);
      return fonts.map(font => font.family);
    })().catch(error => { loadedBases.delete(key); throw error; });
    loadedBases.set(key, pending);
  }
  return loadedBases.get(key)!;
}

// Only fetch verified bytes for the next quotation. Keep a slot free for
// foreground requests and leave the visible paragraph's font stack alone.
export async function warmQuoteFonts(quote: string, current: () => boolean, baseUrl = preferredBase) {
  if (!quote || document.hidden || (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData) return;
  const loaded = await loadManifest(baseUrl);
  const { shards } = manifestCoverage(loaded.manifest);
  const requested = new Set<FontShard>();
  for (const char of quote) for (const shard of shards.get(char) ?? []) requested.add(shard);
  for (const shard of requested) {
    if (document.hidden || !current() || activeDownloads >= 2) return;
    await loadFontAsset(shard, loaded.baseUrl);
  }
}

export async function prepareFlowFonts(frames: Array<{ quote: string; fullText?: string }>, baseUrl = preferredBase, onProgress?: (progress: FontProgress) => void): Promise<FontReady> {
  const report = (progress: FontProgress) => { try { onProgress?.(progress); } catch { /* An observer cannot make a verified font unusable. */ } };
  report({ phase: 'manifest', loaded: 0, total: 0 });
  baseUrl = baseUrl.replace(/\/$/, '');
  const text = Array.from(new Set(frames.flatMap(frame => Array.from(`${frame.quote}${frame.fullText || frame.quote}`)))).join('');
  const loaded = await loadManifest(baseUrl);
  const { manifest } = loaded;
  // A manifest fallback also chooses the origin for its shards. Do not send
  // every shard back to a CDN which has already failed this preparation.
  baseUrl = loaded.baseUrl;
  const { supported, shards, subset } = manifestCoverage(manifest);
  // A saved authority revision may contain a character outside the release.
  // Browser text and Canvas 2D both keep it in the platform serif stack.
  const needsOutline = (char: string) => !lineControl.test(char) && (manifest.schemaVersion !== 2 || supported.has(char));
  if (Array.from(text).some(char => needsOutline(char) && !supported.has(char) && !hasGlyph(char))) throw new Error('FONT_UNCOVERED');

  const required = new Set<FontShard>();
  for (const char of text) for (const shard of shards.get(char) ?? []) required.add(shard);
  const needed = manifest.shards.filter(shard => required.has(shard));
  const assets = [...manifest.baseFonts || [], ...needed];
  let loadedAssets = 0;
  report({ phase: 'fonts', loaded: 0, total: assets.length });
  // Schedule the base faces first within the same global download cap.
  const basesReady = prepareBaseFonts(manifest, baseUrl);
  const shardsReady = prepareShards(needed, baseUrl, subset);
  // Observe the same cached asset promises, including for concurrent callers.
  // Downloads count only after byte-length and SHA verification, before face installation.
  const progressReady = Promise.all(assets.map(asset => loadFontAsset(asset, baseUrl).then(() => {
    report({ phase: 'fonts', loaded: ++loadedAssets, total: assets.length });
  })));
  const [baseFamilies, shardFamilies] = await Promise.all([basesReady, shardsReady, progressReady]);
  // Keep the manifest order even when downloads finish in a different order.
  const families = [...baseFamilies, ...new Set(shardFamilies)];

  if (Array.from(text).some(char => needsOutline(char) && !hasGlyph(char))) throw new Error('FONT_UNCOVERED');
  const family = [...families.map(name => `"${name}"`), ...systemSerif].join(', ');
  publishAvailableFaces(manifest);
  report({ phase: 'ready', loaded: assets.length, total: assets.length });
  return { version: manifest.version, family, families, characters: text };
}
