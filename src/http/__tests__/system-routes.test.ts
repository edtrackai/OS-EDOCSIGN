import { expect, test } from 'vitest';
import { SYSTEM_ROUTES } from '../../contract/index.js';
import { fixture } from './fixture.js';

test('system routes and mounted page router', async () => {
  const f = await fixture();
  try {
    expect((await f.call(SYSTEM_ROUTES.health)).status).toBe(200);
    expect((await f.call(SYSTEM_ROUTES.ready)).status).toBe(200);
    expect(await (await f.call('/stand-in')).text()).toBe('page');
  } finally { await f.close(); }
});
