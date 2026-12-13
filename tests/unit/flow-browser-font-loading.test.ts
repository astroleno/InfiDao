import { TextDecoder } from 'node:util';
jest.mock('@/lib/flow-browser/glyph-outline', () => ({ installFont: jest.fn(), installBaseFonts: jest.fn(), hasGlyph: () => true }));
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createHash, webcrypto } from 'node:crypto';
import { FLOW_RELEASE } from '@/lib/flow-browser/release.generated';
import { waitFor } from '@testing-library/react';

describe('font asset readiness', () => {
  const previousFetch = Object.getOwnPropertyDescriptor(global, 'fetch');
  const previousFontFace = Object.getOwnPropertyDescriptor(global, 'FontFace');
  const previousFonts = Object.getOwnPropertyDescriptor(document, 'fonts');
  const previousCrypto = Object.getOwnPropertyDescriptor(global, 'crypto');
  const previousTextDecoder = Object.getOwnPropertyDescriptor(global, 'TextDecoder');
  const testHash = createHash('sha256').update(Buffer.alloc(2)).digest('hex');
  const manifest = { version: 'v1', shards: [{ id: 'one', file: 'one.ttf', characters: '甲', bytes: 2, sha256: testHash }] };
  let fetchMock: jest.Mock;
  let faceMock: jest.Mock;
  let prepare: typeof import('@/lib/flow-browser/fonts').prepareFlowFonts;

  beforeEach(() => {
    jest.resetModules();
    fetchMock = jest.fn(async (url: string) => url.endsWith('manifest.json')
      ? { ok: true, json: async () => manifest }
      : { ok: true, arrayBuffer: async () => new ArrayBuffer(2) });
    faceMock = jest.fn().mockImplementation(() => ({ load: async () => ({}) }));
    Object.defineProperty(global, 'fetch', { configurable: true, value: fetchMock });
    Object.defineProperty(global, 'FontFace', { configurable: true, value: faceMock });
    Object.defineProperty(document, 'fonts', { configurable: true, value: { add: jest.fn() } });
    Object.defineProperty(global, 'crypto', { configurable: true, value: webcrypto });
    Object.defineProperty(global, 'TextDecoder', { configurable: true, value: TextDecoder });
    const original = require('@/lib/flow-browser/fonts').prepareFlowFonts as typeof prepare;
    prepare = (frames, baseUrl = '/test-fonts', onProgress) => original(frames, baseUrl, onProgress);
  });

  afterEach(() => {
    jest.useRealTimers();
    for (const [object, key, descriptor] of [
      [global, 'fetch', previousFetch], [global, 'FontFace', previousFontFace], [document, 'fonts', previousFonts], [global, 'crypto', previousCrypto], [global, 'TextDecoder', previousTextDecoder],
    ] as const) {
      if (descriptor) Object.defineProperty(object, key, descriptor);
      else Reflect.deleteProperty(object, key);
    }
  });

  test('a verified continuation can warm the bytes without installing faces or changing the current font', async () => {
    const { warmQuoteFonts } = require('@/lib/flow-browser/fonts') as typeof import('@/lib/flow-browser/fonts');
    const before = document.documentElement.style.getPropertyValue('--flow-classic-family');
    await warmQuoteFonts('甲', () => false, '/test-fonts');
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(['/test-fonts/manifest.json']);
    await warmQuoteFonts('甲', () => true, '/test-fonts');
    expect(faceMock).not.toHaveBeenCalled();
    expect(document.documentElement.style.getPropertyValue('--flow-classic-family')).toBe(before);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(['/test-fonts/manifest.json', '/test-fonts/one.ttf']);
    await prepare([{ quote: '甲' }]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(faceMock).toHaveBeenCalledTimes(1);
  });

  test('concurrent callers both wait for the shard face to finish loading', async () => {
    let release!: () => void;
    let started!: () => void;
    const loading = new Promise<void>(resolve => { release = resolve; });
    const shardStarted = new Promise<void>(resolve => { started = resolve; });
    faceMock.mockImplementation((family: string) => ({ load: () => {
      if (family.startsWith('InfiDao-one-')) { started(); return loading; }
      return Promise.resolve();
    } }));
    const first = prepare([{ quote: '甲' }]);
    await shardStarted;
    let secondReady = false;
    const second = prepare([{ quote: '甲' }]).then(value => { secondReady = true; return value; });
    await Promise.resolve();
    await Promise.resolve();
    expect(secondReady).toBe(false);
    release();
    const [a, b] = await Promise.all([first, second]);
    expect(a.family).toBe(b.family);
    expect(fetchMock.mock.calls.filter(([url]) => url.endsWith('one.ttf'))).toHaveLength(1);
    expect(faceMock.mock.calls.filter(([family]) => family.startsWith('InfiDao-one-'))).toHaveLength(1);
  });

  test('each observer counts verified assets without adding downloads, and waits for faces before reporting ready', async () => {
    let release!: () => void;
    faceMock.mockImplementation(() => ({ load: () => new Promise<void>(resolve => { release = resolve; }) }));
    const firstProgress = jest.fn(), secondProgress = jest.fn();
    const first = prepare([{ quote: '甲' }], '/test-fonts', firstProgress);
    const second = prepare([{ quote: '甲' }], '/test-fonts', secondProgress);
    await waitFor(() => expect(firstProgress).toHaveBeenCalledWith({ phase: 'fonts', loaded: 1, total: 1 }));
    expect(firstProgress).not.toHaveBeenCalledWith({ phase: 'ready', loaded: 1, total: 1 });
    release(); await Promise.all([first, second]);
    expect(firstProgress).toHaveBeenLastCalledWith({ phase: 'ready', loaded: 1, total: 1 });
    expect(secondProgress).toHaveBeenLastCalledWith({ phase: 'ready', loaded: 1, total: 1 });
    expect(fetchMock.mock.calls.filter(([url]) => url.endsWith('one.ttf'))).toHaveLength(1);
  });

  test('corrupt assets never advance progress and observer failures do not break valid fonts', async () => {
    const progress = jest.fn();
    fetchMock.mockImplementationOnce(async () => ({ ok: true, json: async () => manifest }))
      .mockImplementationOnce(async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(1) }));
    await expect(prepare([{ quote: '甲' }], '/test-fonts', progress)).rejects.toThrow('FONT_INCOMPLETE');
    expect(progress).not.toHaveBeenCalledWith(expect.objectContaining({ loaded: 1 }));
    await expect(prepare([{ quote: '甲' }], '/test-fonts', () => { throw new Error('observer'); })).resolves.toMatchObject({ version: 'v1' });
  });

  test('rejects truncated shards and retries rather than caching the failure', async () => {
    fetchMock.mockImplementationOnce(async () => ({ ok: true, json: async () => manifest }))
      .mockImplementationOnce(async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(1) }));
    await expect(prepare([{ quote: '甲' }])).rejects.toThrow('FONT_INCOMPLETE');
    await expect(prepare([{ quote: '甲' }])).resolves.toMatchObject({ version: 'v1' });
    expect(fetchMock.mock.calls.filter(([url]) => url.endsWith('one.ttf'))).toHaveLength(2);
  });

  test.each(['headers', 'body'])('times out stalled %s and permits a later font retry', async stage => {
    jest.useFakeTimers();
    fetchMock.mockImplementation(async (url: string, options: RequestInit) => {
      if (url.endsWith('manifest.json')) return { ok: true, json: async () => manifest };
      const stalled = () => new Promise<never>((_, reject) => options.signal!.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
      return stage === 'headers' ? stalled() : { ok: true, arrayBuffer: stalled };
    });
    const failed = expect(prepare([{ quote: '甲' }])).rejects.toThrow('FONT_TIMEOUT');
    await jest.advanceTimersByTimeAsync(8_000);
    await failed;
    fetchMock.mockImplementation(async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(2) }));
    await expect(prepare([{ quote: '甲' }])).resolves.toMatchObject({ version: 'v1' });
    expect(jest.getTimerCount()).toBe(0);
  });

  test('keeps manifests separate for different asset bases', async () => {
    fetchMock.mockImplementation(async (url: string) => ({ ok: true, json: async () => ({ version: url, shards: [] }) }));
    expect((await prepare([], '/version-a')).version).toBe('/version-a/manifest.json');
    expect((await prepare([], '/version-b')).version).toBe('/version-b/manifest.json');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test('a late preparation keeps every installed face available to the current reader', async () => {
    const shards = Array.from('甲乙', (characters, index) => ({ id: String(index), file: `${index}.ttf`, characters, bytes: 2, sha256: testHash }));
    let release!: () => void;
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith('manifest.json')) return { ok: true, json: async () => ({ version: 'union', shards }) };
      if (url.endsWith('0.ttf')) await new Promise<void>(resolve => { release = resolve; });
      return { ok: true, arrayBuffer: async () => new ArrayBuffer(2) };
    });
    const late = prepare([{ quote: '甲' }]);
    await prepare([{ quote: '乙' }]);
    expect(document.documentElement.style.getPropertyValue('--flow-classic-family')).toContain('InfiDao-1-');
    release(); await late;
    const family = document.documentElement.style.getPropertyValue('--flow-classic-family');
    expect(family).toContain('InfiDao-0-'); expect(family).toContain('InfiDao-1-');
    expect(family.indexOf('InfiDao-0-')).toBeLessThan(family.indexOf('InfiDao-1-'));
  });

  test('publishes the primary face while the supplement and a distant rare glyph are pending', async () => {
    const bases = ['EarlyKangxi', 'LaterSupplement'].map((family, i) => ({
      id: 'base-' + i, file: 'base-' + i + '.woff', family, bytes: 2, sha256: testHash,
    }));
    let release!: () => void;
    const stalled = new Promise<void>(resolve => { release = resolve; });
    const progress = jest.fn();
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith('manifest.json')) return { ok: true, json: async () => ({ ...manifest, baseCharacters: '知', baseFonts: bases }) };
      if (!url.endsWith('base-0.woff')) await stalled;
      return { ok: true, arrayBuffer: async () => new ArrayBuffer(2) };
    });
    const all = prepare([{ quote: '知' }, { quote: '甲' }], undefined, progress);
    const family = () => document.documentElement.style.getPropertyValue('--flow-classic-family');
    await waitFor(() => expect(family()).toMatch(/^"EarlyKangxi"/));
    expect(family()).not.toContain('LaterSupplement');
    expect(progress).not.toHaveBeenCalledWith(expect.objectContaining({ phase: 'ready' }));
    release();
    await all;
    expect(family()).toMatch(/^"EarlyKangxi", "LaterSupplement", "InfiDao-one-/);
    expect(progress).toHaveBeenLastCalledWith({ phase: 'ready', loaded: 3, total: 3 });
  });

  test('shares verified base bytes between DOM and canvas and skips redundant shards', async () => {
    const bases = ['Primary', 'Supplement'].map((family, i) => ({ id: 'base-' + i, file: 'base-' + i + '.woff', family, bytes: 2, sha256: testHash }));
    fetchMock.mockImplementation(async (url: string) => url.endsWith('manifest.json')
      ? { ok: true, json: async () => ({ ...manifest, baseCharacters: '甲', baseFonts: bases }) }
      : { ok: true, arrayBuffer: async () => new ArrayBuffer(2) });
    const [first, second] = await Promise.all([prepare([{ quote: '甲' }]), prepare([{ quote: '甲' }])]);
    expect(first.families).toEqual(['Primary', 'Supplement']); expect(second.family).toBe(first.family);
    expect(fetchMock.mock.calls.map(call => call[0])).toEqual(['/test-fonts/manifest.json', '/test-fonts/base-0.woff', '/test-fonts/base-1.woff']);
    const { installBaseFonts } = require('@/lib/flow-browser/glyph-outline');
    expect(installBaseFonts).toHaveBeenCalledTimes(1);
    const buffers = installBaseFonts.mock.calls[0][0];
    expect(installBaseFonts.mock.calls[0][1]).toBe('甲');
    // Digest verification can finish in either order. Check the actual
    // family-to-buffer identity and the canvas manifest order independently.
    expect(faceMock).toHaveBeenCalledTimes(2);
    expect(buffers).toHaveLength(2);
    bases.forEach(({ family }, index) => {
      expect(faceMock.mock.calls.find(([name]) => name === family)?.[1]).toBe(buffers[index]);
    });
  });

  test('rejects same-size corrupt bytes and never silently skips integrity checks', async () => {
    fetchMock.mockImplementationOnce(async () => ({ ok: true, json: async () => manifest }))
      .mockImplementationOnce(async () => ({ ok: true, arrayBuffer: async () => Uint8Array.of(1, 1).buffer }));
    await expect(prepare([{ quote: '甲' }])).rejects.toThrow('FONT_INTEGRITY');
    Object.defineProperty(global, 'crypto', { configurable: true, value: {} });
    await expect(prepare([{ quote: '甲' }])).rejects.toThrow('FONT_INTEGRITY_UNAVAILABLE');
    expect(faceMock).not.toHaveBeenCalled();
  });

  test('downloads different shards concurrently with a shared cap and preserves family order', async () => {
    const shards = Array.from('甲乙丙丁戊', (characters, index) => ({ id: String(index), file: `${index}.ttf`, characters, bytes: 2, sha256: testHash }));
    const releases: Array<() => void> = [];
    let active = 0, peak = 0;
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith('manifest.json')) return { ok: true, json: async () => ({ version: 'parallel', shards }) };
      active++; peak = Math.max(peak, active);
      await new Promise<void>(resolve => { releases.push(() => { active--; resolve(); }); });
      return { ok: true, arrayBuffer: async () => new ArrayBuffer(2) };
    });
    const first = prepare([{ quote: '甲乙丙丁戊' }]);
    const second = prepare([{ quote: '甲乙丙丁戊' }]);
    // Drain deterministic microtasks without timers or network timing assumptions.
    for (let i = 0; i < 30 && releases.length < 3; i++) await Promise.resolve();
    expect(releases).toHaveLength(3);
    expect(active).toBe(3);
    releases[2]!(); releases[1]!(); releases[0]!();
    // Real WebCrypto completes outside the microtask queue.
    await waitFor(() => expect(releases).toHaveLength(5));
    releases[4]!(); releases[3]!();
    const [a, b] = await Promise.all([first, second]);
    expect(peak).toBe(3);
    expect(fetchMock.mock.calls.filter(([url]) => url.endsWith('.ttf'))).toHaveLength(5);
    expect(a.families).toEqual(shards.map(shard => `InfiDao-${shard.id}-${testHash}`));
    expect(a.family).toBe(b.family);
  });

  test('keeps an unknown historical character available through the browser serif fallback', async () => {
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ schemaVersion: 2, ...manifest }) });
    const result = await prepare([{ quote: '𠔉' }]);
    expect(result.characters).toBe('𠔉');
    expect(result.family).toContain('Songti TC');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test('a delayed range cannot block the rest of a verified batch', async () => {
    const shards = Array.from('甲乙', (characters, i) => ({ id: String(i), file: i + '.woff', characters, bytes: 2, sha256: testHash }));
    let release!: () => void;
    const delayed = new Promise<void>(resolve => { release = resolve; });
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith('manifest.json')) return { ok: true, json: async () => ({ version: 'slow', schemaVersion: 2, shards }) };
      if (url.endsWith('1.woff')) await delayed;
      return { ok: true, arrayBuffer: async () => new ArrayBuffer(2) };
    });
    const ready = jest.fn();
    document.addEventListener('infidao:glyphs-ready', ready);
    try {
      const loading = prepare([{ quote: '甲乙' }]);
      await waitFor(() => expect(document.fonts.add).toHaveBeenCalledTimes(1));
      release();
      await loading;
      expect(ready.mock.calls.map(([event]) => event.detail)).toEqual(['甲', '乙']);
    } finally {
      release();
      document.removeEventListener('infidao:glyphs-ready', ready);
    }
  });

  test('a burst of verified ranges refreshes the same font once, including concurrent readers', async () => {
    const shards = Array.from('甲乙丙丁', (characters, i) => ({ id: String(i), file: i + '.woff', characters, bytes: 2, sha256: testHash }));
    fetchMock.mockImplementation(async (url: string) => url.endsWith('manifest.json')
      ? { ok: true, json: async () => ({ version: 'burst', schemaVersion: 2, shards }) }
      : { ok: true, arrayBuffer: async () => new ArrayBuffer(2) });
    const ready = jest.fn();
    document.addEventListener('infidao:glyphs-ready', ready);
    try {
      await Promise.all([prepare([{ quote: '甲乙丙丁' }]), prepare([{ quote: '丙丁甲乙' }])]);
      expect(document.fonts.add).toHaveBeenCalledTimes(4);
      expect(ready).toHaveBeenCalledTimes(1);
      expect(new Set(ready.mock.calls[0]![0].detail)).toEqual(new Set('甲乙丙丁'));
    } finally { document.removeEventListener('infidao:glyphs-ready', ready); }
  });

  test('disjoint ranges install independently under a stable family, overlapping ranges keep manifest priority', async () => {
    const shards = ['甲', '乙'].map((characters, i) => ({ id: String(i), file: i + '.woff', characters, bytes: 2, sha256: testHash }));
    fetchMock.mockImplementation(async (url: string) => url.endsWith('manifest.json')
      ? { ok: true, json: async () => ({ version: 'release', schemaVersion: 2, shards }) }
      : { ok: true, arrayBuffer: async () => new ArrayBuffer(2) });
    const ready = jest.fn();
    document.addEventListener('infidao:glyphs-ready', ready);
    try {
      const first = await prepare([{ quote: '甲' }]);
      const stack = document.documentElement.style.getPropertyValue('--flow-classic-family');
      const second = await prepare([{ quote: '甲乙' }]);
      expect(first.family).toEqual(second.family);
      expect(document.documentElement.style.getPropertyValue('--flow-classic-family')).toEqual(stack);
      expect(faceMock.mock.calls.map(([family, , descriptors]) => [family, descriptors.unicodeRange]))
        .toEqual([[first.families[0], 'U+7532'], [first.families[0], 'U+4e59']]);
      expect(ready.mock.calls.map(([event]) => event.detail)).toEqual(['甲', '乙']);
      const overlap = shards.map((row, i) => ({ ...row, id: 'other' + i, characters: '甲' }));
      fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ version: 'other', schemaVersion: 2, shards: overlap }) });
      const result = await prepare([{ quote: '甲' }], '/overlap');
      expect(result.families).toEqual(overlap.map(row => 'InfiDao-' + row.id + '-' + testHash));
    } finally { document.removeEventListener('infidao:glyphs-ready', ready); }
  });

  test('a failed CDN shard loads the pinned same-origin copy with the same integrity metadata', async () => {
    const original = process.env.NEXT_PUBLIC_FLOW_FONT_CDN_BASE;
    const manifest = JSON.parse(readFileSync(path.join(process.cwd(), 'public', FLOW_RELEASE.fontBasePath, 'manifest.json'), 'utf8'));
    const character = Array.from(manifest.shards[0].characters as string).find(value => /\p{L}/u.test(value)) || '甲';
    process.env.NEXT_PUBLIC_FLOW_FONT_CDN_BASE = 'https://cdn.example.invalid/flow/v-' + manifest.version;
    jest.resetModules();
    const fallback = require('@/lib/flow-browser/fonts').prepareFlowFonts as typeof prepare;
    fetchMock.mockImplementation(async (url: string) => {
      if (!url.endsWith('manifest.json') && url.startsWith('https://cdn.example.invalid/')) return { ok: false };
      const asset = url.replace('https://cdn.example.invalid', '').replace('/flow/v-', '/flow-assets/v-');
      const bytes = readFileSync(path.join(process.cwd(), 'public', asset));
      return { ok: true, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) };
    });
    try {
      expect((await fallback([{ quote: character }])).version).toBe(manifest.version);
      expect(fetchMock.mock.calls.some(([url]) => url.startsWith('https://cdn.example.invalid/') && url.endsWith('.woff'))).toBe(true);
      expect(fetchMock.mock.calls.some(([url]) => url.startsWith('/flow-assets/') && url.endsWith('.woff'))).toBe(true);
    } finally {
      if (original === undefined) delete process.env.NEXT_PUBLIC_FLOW_FONT_CDN_BASE;
      else process.env.NEXT_PUBLIC_FLOW_FONT_CDN_BASE = original;
    }
  });

  test('a stalled CDN manifest falls back once and all shards use the selected origin', async () => {
    jest.useFakeTimers();
    const original = process.env.NEXT_PUBLIC_FLOW_FONT_CDN_BASE;
    const manifest = JSON.parse(readFileSync(path.join(process.cwd(), 'public', FLOW_RELEASE.fontBasePath, 'manifest.json'), 'utf8'));
    const character = Array.from(manifest.shards[0].characters as string).find(value => /\p{L}/u.test(value)) || '甲';
    process.env.NEXT_PUBLIC_FLOW_FONT_CDN_BASE = 'https://cdn.example.invalid/flow/v-' + manifest.version;
    jest.resetModules();
    const fallback = require('@/lib/flow-browser/fonts').prepareFlowFonts as typeof prepare;
    fetchMock.mockImplementation(async (url: string, options: RequestInit) => {
      if (url.startsWith('https://cdn.example.invalid/')) return new Promise<never>((_, reject) =>
        options.signal!.addEventListener('abort', () => reject(new Error('stalled CDN')), { once: true }));
      const bytes = readFileSync(path.join(process.cwd(), 'public', url));
      return { ok: true, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) };
    });
    try {
      const ready = fallback([{ quote: character }]);
      await jest.advanceTimersByTimeAsync(8_000);
      expect((await ready).version).toBe(manifest.version);
      expect(fetchMock.mock.calls.filter(([url]) => url.startsWith('https://cdn.example.invalid/'))).toHaveLength(1);
      expect(fetchMock.mock.calls.some(([url]) => url.startsWith('/flow-assets/') && url.endsWith('.woff'))).toBe(true);
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      if (original === undefined) delete process.env.NEXT_PUBLIC_FLOW_FONT_CDN_BASE;
      else process.env.NEXT_PUBLIC_FLOW_FONT_CDN_BASE = original;
    }
  });
});
