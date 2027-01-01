import { it } from 'vitest';
import { checkFormats } from './png-fixtures.js';

it('validates and seals rgba PNGs at every bit depth, with transparency and Adam7', async () => {
  await checkFormats(6, [8,16]);
}, 55000);
