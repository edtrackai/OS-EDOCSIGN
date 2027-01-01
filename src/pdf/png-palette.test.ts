import { it } from 'vitest';
import { checkFormats } from './png-fixtures.js';

it('validates and seals palette PNGs at every bit depth, with transparency and Adam7', async () => {
  await checkFormats(3, [1,2,4,8]);
}, 55000);
