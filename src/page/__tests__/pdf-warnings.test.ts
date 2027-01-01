import { expect, it } from 'vitest';
import { isHarmlessPdfWarning } from '../client/pdf-warnings.js';

it.each([
  'Warning: TT: CALL invalid functions stack delta.',
  'Warning: TT: CALL non-existent function',
  'Warning: TT: nested FDEFs not allowed',
  'Warning: TT: ENDF bad stack',
  'Warning: TT: nested IDEFs not allowed',
  'Warning: TT: complementing a missing function tail',
  'Warning: TT: more functions defined than expected',
  'Warning: TT: invalid function id: 17',
  'Warning: TT: undefined function: 0',
  'Warning: CFF stem hints are in wrong order',
  'Warning: Failed to compile PostScript function to wasm, falling back to JS',
  'Warning: GlobalImageCache.setData - cache limit reached.',
  'Warning: Name token is longer than allowed by the spec: 130',
  'Warning: Optional content group not found: 540R',
  'Warning: Optional content group not found: 540R2',
])('allows the reviewed warning %s', message => {
  expect(isHarmlessPdfWarning(message)).toBe(true);
});

it.each([
  'Warning: Unable to decode image "img_p0_1": "JpxError: No size marker found in JPX stream".',
  "Warning: Dependent image isn't ready yet",
  'Warning: getOperatorList - ignoring XObject: "FormatError".',
  'Warning: getPathGenerator - ignoring character: "FormatError".',
  'Warning: Font "F1" is not available -- attempting to fallback to a default font.',
  'Warning: CMYK fallback: DeviceCMYK',
  'Warning: Optional content group not found: R',
  'Warning: Optional content group not found: -540R',
  'Warning: Optional content group not found: 540 R',
  'Warning: Optional content group not found: 540R2x',
  'Warning: Optional content group not found: 540R\n',
  'Warning: Optional content group not found: 540R with content dropped',
  'Warning: Filter "Crypt" is missing a cipher transform.',
  'Warning: Incorrect \'loca\' table length -- attempting to fix it.',
  'Warning: Indexing all PDF objects',
  'Warning: Badly formatted number: minus sign in the middle',
  'Warning: TT: glyph outline could not be decoded',
  'Warning: TT: undefined function: 1 and glyph deleted',
  'Warning: TT: undefined function: 1\n',
  'Warning: TT: undefined function: -1',
  'Warning: CFF stem hints are in wrong order; glyph discarded',
  'Warning: Name token is longer than allowed by the spec: 130 and truncated',
  'Warning: Name token is longer than allowed by the spec: 127',
  'Warning: GlobalImageCache.setData - cache limit reached. Other content missing.',
  'Warning: A new warning from a future PDF.js version',
  'TT: CALL non-existent function',
])('blocks an unreviewed warning %s', message => {
  expect(isHarmlessPdfWarning(message)).toBe(false);
});

it('rejects non-string and multi-argument warnings', () => {
  expect(isHarmlessPdfWarning()).toBe(false);
  expect(isHarmlessPdfWarning(new Error('Warning: TT: CALL non-existent function'))).toBe(false);
  expect(isHarmlessPdfWarning('Warning: TT: CALL non-existent function', 'image missing')).toBe(false);
});
