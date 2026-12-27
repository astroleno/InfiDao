// Only the query and the search view are folded. A match has to point back
// into the *original* passage, even when OpenCC expands a BMP glyph to two
// UTF-16 units (for example 纁 → 𫄸).
const traditional = require('../../../shared/content/traditional-simplified.json') as Record<string, string>;
const otherForms: Record<string, string> = { 兎: '兔', 蹞: '跬', 馀: '余', 氷: '冰', 覩: '睹' };
const alternate = new RegExp('[' + Object.keys({ ...traditional, ...otherForms }).join('') + ']', 'gu');

export function foldReading(value: string) {
  return value.replace(alternate, glyph => {
    const mapped = traditional[glyph] ?? glyph;
    return otherForms[mapped] ?? mapped;
  });
}

export interface ReadingText { original: string; text: string; offsets?: number[] }

export function readingText(original: string): ReadingText {
  const text = foldReading(original);
  if (text === original || !/[\u{10000}-\u{10ffff}]/u.test(original + text)) return { original, text };
  const offsets = [0];
  let source = 0, index = 0;
  for (const glyph of original) {
    source += glyph.length;
    index += foldReading(glyph).length;
    offsets[index] = source;
  }
  return { original, text, offsets };
}
