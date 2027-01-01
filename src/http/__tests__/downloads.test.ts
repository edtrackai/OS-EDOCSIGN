import { expect, test } from 'vitest';
import { fixture, id } from './fixture.js';

test.each([['original', 'original.pdf'], ['presented', 'presented.pdf'], ['sealed', 'signed.pdf'], ['certificate', 'certificate.pdf']])('downloads %s with the right name', async (file, filename) => {
  const f = await fixture();
  try {
    const response = await f.call('/v1/signature-requests/' + id + '/files/' + file);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('application/pdf');
    expect(response.headers.get('content-disposition')).toBe('attachment; filename="' + filename + '"');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
  } finally { await f.close(); }
});

test('storage failures release download slots', async () => {
  const f = await fixture();
  try {
    const path = '/v1/signature-requests/' + id + '/files/original';
    for (let i = 0; i < 2; i++) {
      f.signing.readFile.mockRejectedValueOnce(new Error('Storage unavailable'));
      const failure = await f.call(path);
      expect(failure.status).toBe(500);
      await failure.text();
    }
    const success = await f.call(path);
    expect(success.status).toBe(200);
    expect((await success.arrayBuffer()).byteLength).toBe(3);
  } finally { await f.close(); }
});
