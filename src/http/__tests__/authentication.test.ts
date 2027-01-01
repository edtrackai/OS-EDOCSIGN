import { expect, test } from 'vitest';
import { fixture, revokedKey, expiredKey } from './fixture.js';

test('missing, malformed, revoked and expired keys are rejected before path validation', async () => {
  const f = await fixture();
  try {
    for (const authorization of ['', 'Bearer invalid', 'Bearer ' + revokedKey, 'Bearer ' + expiredKey]) {
      const response = await f.call('/v1/documents/bad', { headers: { authorization } });
      expect(response.status).toBe(401);
      expect((await response.json()).error.code).toBe('unauthorized');
    }
  } finally { await f.close(); }
});
