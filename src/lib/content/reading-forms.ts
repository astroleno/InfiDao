// Only the query and the search view are folded. A match has to point back
// into the *original* passage, even when OpenCC expands a BMP glyph to two
// UTF-16 units (for example 纁 → 𫄸).
const { normalize } = require('../../../shared/content/text.cjs') as { normalize(text: string): string };
const traditional = require('../../../shared/content/traditional-simplified.json') as Record<string, string>;
const otherForms: Record<string, string> = { 兎: '兔', 蹞: '跬', 馀: '余', 氷: '冰', 覩: '睹' };
const needsFolding = new RegExp('[' + Object.keys({ ...traditional, ...otherForms }).join('') + ']', 'u');

export function foldReading(value: string) {
  return needsFolding.test(value) ? normalize(value).replace(/[兎蹞馀氷覩]/gu, glyph => otherForms[glyph]!) : value;
}

export function readingText(original: string) {
  const text = foldReading(original);
  if (text === original || !/[\u{10000}-\u{10ffff}]/u.test(original + text)) return { text };
  const offsets = [0];
  let source = 0, index = 0;
  for (const glyph of original) {
    source += glyph.length;
    index += foldReading(glyph).length;
    offsets[index] = source;
  }
  return { text, offsets };
}
