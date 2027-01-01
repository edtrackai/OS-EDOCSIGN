import { verifyWebhook } from '../../../examples/outside-client/client.mjs';
import { expect, it } from 'vitest';
import { retryDelaySeconds } from '../index.js';
import type { Transport } from '../network.js';
import { fixture } from './fake.js';

it('deduplicates concurrent fan-out and keeps the delivery id even after idempotency cleanup', async () => {
  const f = fixture();
  await f.create();
  await Promise.all([f.fanOut(), f.fanOut()]);
  expect(f.jobs).toHaveLength(1);
  const original = f.delivery();
  f.advance(31 * 86400_000);
  f.idempotency.clear();
  await f.fanOut();
  expect(f.jobs).toHaveLength(2);
  expect(f.jobs[1]).toEqual(original);
});

it('can retry past a day of downtime, retaining the event and refreshing the signature time', async () => {
  const sent: Parameters<Transport>[0][] = [];
  const f = fixture(undefined, async input => {
    sent.push(input);
    return f.now() - start >= 86400_000 ? 204 : 503;
  });
  const start = f.now();
  const endpoint = await f.create();
  await f.fanOut();
  let recovered = false;
  for (let attempt = 1; attempt <= 10; attempt++) {
    if (f.now() - start >= 86400_000) {
      await f.service.runDelivery(f.delivery());
      recovered = true;
      break;
    }
    await expect(f.service.runDelivery(f.delivery())).rejects.toMatchObject({ code: 'unavailable' });
    const seconds = retryDelaySeconds(attempt);
    expect(seconds).not.toBeNull();
    f.advance(seconds! * 1000);
  }
  expect(recovered).toBe(true);
  const latest = sent.at(-1)!;
  const check = (input: Parameters<Transport>[0], now: number) =>
    verifyWebhook({ secret: endpoint.secret, headers: input.headers, rawBody: input.body, now });
  expect(check(latest, f.now())).toEqual(f.event);
  expect(() => check(sent[0]!, f.now())).toThrow();
  expect(() => check(latest, f.now() + 301_000)).toThrow();
  expect(() => check(latest, f.now() - 301_000)).toThrow();
  expect(sent.every(input => input.headers['webhook-id'] === f.delivery().deliveryId)).toBe(true);
  expect(f.warnings).toHaveLength(sent.length - 1);
});

it('refuses to sign with an invalid clock value', async () => {
  let deliveries = 0;
  const f = fixture(undefined, async () => { deliveries++; return 204; });
  await f.create();
  await f.fanOut();
  f.advance(Number.NaN);
  await expect(f.service.runDelivery(f.delivery())).rejects.toMatchObject({ code: 'internal_error' });
  expect(deliveries).toBe(0);
  expect(f.warnings[0]?.fields?.reason).toBe('signing_failed');
});
