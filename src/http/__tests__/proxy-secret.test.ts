import { expect, it } from 'vitest';
import { fixture } from './fixture.js';

it('takes the address of a person only from the proxy that knows the secret', async () => {
  const proxySecret = 'a secret'.repeat(5).replaceAll(' ', '-');
  for (const [options, sent, counted] of [
    [{ trustProxy: 1, proxySecret }, proxySecret, '203.0.113.9'],
    [{ trustProxy: 1, proxySecret }, proxySecret + 'x', '127.0.0.1'],
    [{ trustProxy: 1, proxySecret }, undefined, '127.0.0.1'],
    [{ trustProxy: 1, proxySecret }, 'undefined', '127.0.0.1'],
    // Without a secret nothing changes.
    [{ trustProxy: 1 }, undefined, '203.0.113.9'],
  ] as const) {
    const f = await fixture(undefined, undefined, options);
    try {
      const answer = await f.call('/v1/signature-requests', { headers: { authorization: 'Bearer bad', 'x-forwarded-for': '203.0.113.9', ...(sent && { 'proxy-authorization': 'Bearer ' + sent }) } });
      expect(answer.status).toBe(401);
      expect([...f.counters.keys()].filter(key => key.startsWith('auth-ip:'))).toEqual(['auth-ip:' + counted]);
      // The check of the server script comes through the proxy, and the one of the container does not.
      const through = await f.call('/readyz', { headers: { 'x-forwarded-for': '203.0.113.9', ...(sent && { 'proxy-authorization': 'Bearer ' + sent }) } });
      expect(through.status).toBe(counted === '127.0.0.1' ? 421 : 200);
      expect((await f.call('/readyz')).status).toBe(200);
    } finally { await f.close(); }
  }
});
