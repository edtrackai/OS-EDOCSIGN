import { expect, test } from 'vitest';
import { SYSTEM_ROUTES } from '../../contract/index.js';
import { fixture } from './fixture.js';

test('the API description is made once, limited for each address and not sent again to whoever has it', async () => {
  const f = await fixture();
  try {
    const first = await f.call(SYSTEM_ROUTES.openapi), tag = first.headers.get('etag')!;
    expect([first.status, first.headers.get('content-type'), (await first.json()).openapi]).toEqual([200, 'application/json; charset=utf-8', '3.1.0']);
    expect(tag).toMatch(/^"[0-9a-f]{64}"$/);
    const known = await f.call(SYSTEM_ROUTES.openapi, { headers: { 'if-none-match': tag } });
    expect([known.status, await known.text()]).toEqual([304, '']);
    expect(f.counters.get('openapi:127.0.0.1')).toBe(2);
    f.counters.set('openapi:127.0.0.1', 60);
    const refused = await f.call(SYSTEM_ROUTES.openapi);
    expect([refused.status, (await refused.json()).error.code]).toEqual([429, 'rate_limited']);
  } finally { await f.close(); }
});

test('system routes and mounted page router', async () => {
  const f = await fixture();
  try {
    expect((await f.call(SYSTEM_ROUTES.health)).status).toBe(200);
    expect((await f.call(SYSTEM_ROUTES.ready)).status).toBe(200);
    expect(await (await f.call('/stand-in')).text()).toBe('page');
  } finally { await f.close(); }
});
