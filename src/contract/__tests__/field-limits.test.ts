import { expect, it } from 'vitest';
import { FieldInputSchema, LIMITS, PlacementInputSchema } from '../index.js';

const signature = { signer: 'one', type: 'signature', page: 1, x: 10, y: 20, width: 100, height: 40 };
it('applies the limits to each type of box', () => {
  for (const type of ['signature', 'name', 'date']) {
    const limit = type === 'signature' ? LIMITS.signatureBoxPt : LIMITS.textBoxPt;
    const minimum = type === 'signature' ? LIMITS.signatureBoxMinPt : LIMITS.textBoxMinPt;
    expect(FieldInputSchema.safeParse({ ...signature, type, ...minimum }).success).toBe(true);
    expect(FieldInputSchema.safeParse({ ...signature, type, ...minimum, width: minimum.width - 1 }).success).toBe(false);
    expect(FieldInputSchema.safeParse({ ...signature, type, ...minimum, height: minimum.height - 1 }).success).toBe(false);
    expect(FieldInputSchema.safeParse({ ...signature, type, ...limit }).success).toBe(true);
    expect(FieldInputSchema.safeParse({ ...signature, type, width: limit.width + 1 }).success).toBe(false);
    expect(FieldInputSchema.safeParse({ ...signature, type, height: limit.height + 1 }).success).toBe(false);
  }
});
it('identifies overlapping boxes, but accepts touching edges or different pages', () => {
  const parse = (second: object) => PlacementInputSchema.safeParse({ mode: 'fields', fields: [signature, {...signature, signer:'two', ...second}] });
  const overlap = parse({ x: 109 });
  expect(overlap.success).toBe(false);
  if (!overlap.success) expect(overlap.error.issues).toContainEqual(expect.objectContaining({path: ['fields', 1], message: 'Box 2 overlaps box 1'}));
  expect(parse({x:110}).success).toBe(true);
  expect(parse({page:2}).success).toBe(true);
});
