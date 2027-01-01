import { expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { createPdfEngine } from './index.js';

vi.mock('node:fs', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return { ...actual, readFileSync: vi.fn(actual.readFileSync) };
});

it('rejects a damaged copy of the bundled font before serving requests', () => {
  const original = readFileSync(new URL('./DejaVuSans.ttf', import.meta.url));
  const damaged = Buffer.from(original);
  damaged[damaged.length - 1] = damaged[damaged.length - 1]! ^ 1;
  vi.mocked(readFileSync).mockReturnValueOnce(damaged);
  expect(() => createPdfEngine()).toThrow('The bundled PDF font DejaVuSans.ttf is missing or invalid');
  expect(createPdfEngine().formatName('Signer')).toBe('Signer');
});
