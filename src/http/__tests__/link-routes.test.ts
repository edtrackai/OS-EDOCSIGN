import { expect, test } from 'vitest';
import { LINK_ROUTES } from '../../contract/index.js';
import { fixture, id, token } from './fixture.js';

test('link routes reject invalid credentials', async () => {
  const f = await fixture();
  try {
    for (const route of Object.values(LINK_ROUTES)) {
      const response = await f.call(route.path.replace(':requestId', id), { method: route.method, headers: { authorization: 'Bearer bad' } });
      expect((await response.json()).error.code).toBe('link_invalid');
    }
    expect((await f.call('/link/sign/' + id, { headers: { authorization: 'Bearer ' + token } })).status).toBe(200);
  } finally { await f.close(); }
});
