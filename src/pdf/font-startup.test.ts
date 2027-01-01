import { expect, it, vi } from 'vitest';
import { fontCharacters, textWidth } from './font-text.mjs';
import { createPdfEngine } from './index.js';

vi.mock('./font-text.mjs', async importOriginal => {
  const actual = await importOriginal<typeof import('./font-text.mjs')>();
  return { ...actual, fontCharacters: vi.fn(actual.fontCharacters), textWidth: vi.fn(actual.textWidth) };
});

it('reports missing and broken font resources at engine startup and validates a healthy font only once', () => {
  vi.mocked(fontCharacters).mockImplementationOnce(() => { throw new Error('Missing font'); });
  expect(() => createPdfEngine()).toThrow('The bundled PDF font DejaVuSans.ttf is missing or invalid');
  vi.mocked(textWidth).mockReturnValueOnce(NaN);
  expect(() => createPdfEngine()).toThrow('The bundled PDF font DejaVuSans.ttf is missing or invalid');
  const engine = createPdfEngine();
  expect(engine.formatName('Signer')).toBe('Signer');
  vi.mocked(fontCharacters).mockClear();
  vi.mocked(textWidth).mockClear();
  expect(createPdfEngine().formatName('Signer')).toBe('Signer');
  expect(fontCharacters).not.toHaveBeenCalled();
  expect(textWidth).not.toHaveBeenCalled();
});
