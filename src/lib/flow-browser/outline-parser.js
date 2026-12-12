// The stream paints with FontFace and Canvas. Only the wheel needs decoded
// outlines. Next routes the shared glyph runtime's parser dependency here.
let parser;
exports.setOutlineParser = implementation => { parser = implementation; };
exports.parse = (bytes, options) => {
  if (!parser) throw new Error('Wheel outline parser not initialized');
  return parser.parse(bytes, options);
};
