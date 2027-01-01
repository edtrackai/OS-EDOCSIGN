// Exact messages from pdfjs-dist 6.5.438. The viewer draws font outlines
// (disableFontFace), so repairs to hint programs do not change the glyph paths.
const harmless = new Set([
  // sanitizeTTProgram / checkInvalidFunctions: only TrueType hint instructions.
  'Warning: TT: CALL invalid functions stack delta.',
  'Warning: TT: CALL non-existent function',
  'Warning: TT: nested FDEFs not allowed',
  'Warning: TT: ENDF bad stack',
  'Warning: TT: nested IDEFs not allowed',
  'Warning: TT: complementing a missing function tail',
  'Warning: TT: more functions defined than expected',
  // CFFParser.parseCharString: repairs stem hint order, not outline commands.
  'Warning: CFF stem hints are in wrong order',
  // PDFFunctionFactory: the same tint function is executed in JavaScript.
  'Warning: Failed to compile PostScript function to wasm, falling back to JS',
  // GlobalImageCache.setData: skips caching only; the decoded image is still sent.
  'Warning: GlobalImageCache.setData - cache limit reached.',
]);

// These two source sites interpolate only an integer; never match arbitrary
// suffixes or all messages sharing a category such as "TT:".
const hintFunction = /^Warning: TT: (?:invalid function id|undefined function): (?:0|[1-9][0-9]*)(?![\s\S])/u;
// Lexer.getName warns about the token's length, but returns the whole name.
const longName = /^Warning: Name token is longer than allowed by the spec: ([1-9][0-9]*)(?![\s\S])/u;

// Optional-content visibility returns true for a missing group in every drawing path,
// so its content is displayed and nothing is dropped.
const missingOptionalGroup = /^Warning: Optional content group not found: [0-9]+R[0-9]*(?![\s\S])/u;

/** @param {...unknown} args The arguments passed to PDF.js's warning logger. */
export function isHarmlessPdfWarning(...args) {
  if (args.length !== 1 || typeof args[0] !== 'string') return false;
  const message = args[0];
  if (harmless.has(message) || hintFunction.test(message) || missingOptionalGroup.test(message)) return true;
  const nameLength = Number(longName.exec(message)?.[1]);
  return Number.isSafeInteger(nameLength) && nameLength > 127;
}
