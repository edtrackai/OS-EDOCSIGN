import { expect, it } from 'vitest';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { engine, fixture } from './fixtures.js';

it('uses explicit code points in certificate text but requires renderable typed signatures', async () => {
  const input = await fixture();
  const complex = 'Cafe\u0301 Ω Я A\u0338 ا1א क';
  const supported = 'Cafe\u0301 Ω Я';
  expect(() => engine.assertTypedSignature(supported,[])).not.toThrow();
  expect(() => engine.assertTypedSignature(complex,[])).toThrow(expect.objectContaining({ code: 'invalid_request' }));
  input.signers[0]!.signature = { method: 'typed', typedName: complex };
  await expect(engine.seal(input)).rejects.toMatchObject({ code: 'invalid_request' });
  input.signers[0]!.signature = { method: 'typed', typedName: supported };
  input.signers[0]!.name = complex;
  const result = await engine.seal(input);
  const loading = getDocument({ data: result.certificate });
  const doc = await loading.promise;
  try {
    const pages = await Promise.all(Array.from({ length: doc.numPages }, (_, i) => doc.getPage(i + 1)));
    const text = (await Promise.all(pages.map(async page => (await page.getTextContent()).items.map(item => 'str' in item ? item.str : '').join(' ')))).join(' ');
    expect(text).toContain('Café Ω Я A[U+338] [U+627]1[U+5D0] [U+915]');
  } finally { await loading.destroy(); }
  const sealed = getDocument({ data: result.sealed });
  try {
    const page = await (await sealed.promise).getPage(2);
    const text = (await page.getTextContent()).items.map(item => 'str' in item ? item.str : '').join(' ');
    expect(text).toContain('Café Ω Я');
  } finally { await sealed.destroy(); }
}, 15000);
