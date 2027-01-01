import { expect, test } from 'vitest';
import { LIMITS } from '../../contract/index.js';
import { fixture } from './fixture.js';

test('wrong content type and oversized uploads are refused', async () => {
  const f = await fixture();
  try {
    expect((await f.call('/v1/documents', { method: 'POST', body: 'hello' })).status).toBe(415);
    expect((await f.call('/v1/documents', { method: 'POST', headers: { 'content-type': 'application/pdf' }, body: Buffer.alloc(LIMITS.documentBytes + 1) })).status).toBe(413);
    expect(f.signing.uploadDocument).not.toHaveBeenCalled();
  } finally { await f.close(); }
});
