import { PDFArray, PDFDict, PDFHexString, PDFName, PDFNumber, PDFObjectParser, PDFRawStream, PDFString, decodePDFRawStream } from 'pdf-lib';
import ByteStreamModule from 'pdf-lib/cjs/core/parser/ByteStream.js';

const n = PDFName.of;
const delimiter = /[\x00\t\n\f\r ()<>\[\]{}/%]/;

// AP streams may share forms and resources. Memoise their results and bound
// traversal even when a malformed form points back to itself.
export function createAppearanceCheck(context, allowPaths = false, potentialText = false, allowImages = allowPaths) {
  // This pass only finds possible text; PDF.js resolves its font encoding later.
  const containsText = value => potentialText && (value instanceof PDFString || value instanceof PDFHexString) && value.asBytes().length > 0;
  const checked = new Map();
  let remaining = 64 * 1024 * 1024;

  function inspect(stream, inheritedResources, depth = 0, inheritedMode = 0) {
    if (depth > 100) return potentialText;
    const own = stream.dict.lookup(n('Resources'));
    const resources = own instanceof PDFDict ? own : inheritedResources;
    let entries = checked.get(stream);
    if (!entries) checked.set(stream, entries = new Map());
    let modes = entries.get(resources);
    if (!modes) entries.set(resources, modes = new Map());
    if (modes.has(inheritedMode)) return modes.get(inheritedMode);
    modes.set(inheritedMode, false);
    const bytes = decodePDFRawStream(stream).decode();
    remaining -= bytes.length;
    if (remaining < 0) throw new Error('document_unreadable');
    const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1');
    const parser = new PDFObjectParser(ByteStreamModule.default.of(bytes), context);
    let operand, path = false, mode = inheritedMode;
    const states = [];
    while (!parser.bytes.done()) {
      parser.skipWhitespaceAndComments();
      if (parser.bytes.done()) break;
      const start = parser.bytes.offset(), byte = parser.bytes.peek();
      if ([47,40,60,91,43,45,46].includes(byte) || (byte >= 48 && byte <= 57)) {
        try { operand = parser.parseObject(); }
        catch { return potentialText; }
        continue;
      }
      while (!parser.bytes.done() && !delimiter.test(String.fromCharCode(parser.bytes.peek()))) parser.bytes.next();
      if (parser.bytes.offset() === start) return potentialText;
      const operator = text.slice(start, parser.bytes.offset());
      let draws = false;
      if (operator === 'q') states.push(mode);
      else if (operator === 'Q') mode = states.pop() ?? inheritedMode;
      else if (operator === 'Tr' && operand instanceof PDFNumber) mode = operand.asNumber();
      else if (operator === 'Tj' || operator === "'" || operator === '"') draws = mode !== 3 && mode !== 7 && containsText(operand);
      else if (operator === 'TJ' && operand instanceof PDFArray) draws = mode !== 3 && mode !== 7 && operand.asArray().some(containsText);
      else if (operator === 'Do' && operand instanceof PDFName) {
        const table = resources?.lookup(n('XObject'));
        const target = table instanceof PDFDict ? table.lookup(operand) : undefined;
        if (target instanceof PDFRawStream) {
          const subtype = target.dict.lookup(n('Subtype'));
          draws = (allowImages && subtype === n('Image')) || (subtype === n('Form') && inspect(target, resources, depth + 1, mode));
        }
      } else if (allowPaths && ['m','l','c','v','y','re'].includes(operator)) path = true;
      else if (allowPaths && ['S','s','f','F','f*','B','B*','b','b*'].includes(operator)) {
        draws = path;
        path = false;
      } else if (operator === 'n') path = false;
      else if (allowPaths && operator === 'sh' && operand instanceof PDFName) {
        const table = resources?.lookup(n('Shading'));
        draws = table instanceof PDFDict && table.has(operand);
      } else if (operator === 'BI') {
        // Inline image data is binary, not a sequence of PDF operators.
        const ends = text.slice(parser.bytes.offset()).matchAll(/[\x00\t\n\f\r ]EI(?=[\x00\t\n\f\r ]|$)/g);
        const end = ends.next().value;
        if (!end || !ends.next().done) return potentialText;
        parser.bytes.moveTo(parser.bytes.offset() + end.index + end[0].length);
        draws = allowImages;
      }
      if (draws) {
        modes.set(inheritedMode, true);
        return true;
      }
      operand = undefined;
    }
    return false;
  }

  return inspect;
}
