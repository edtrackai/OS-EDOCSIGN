import { expect, it } from 'vitest';
import { ConnectionFailure } from '../network.js';
import { fixture } from './fake.js';

const ipv6 = { address: '2606:4700::1111', family: 6 };
const ipv4 = { address: '8.8.8.8', family: 4 };

it('tries the next checked address without resolving again or changing delivery id', async () => {
  let resolutions = 0;
  const attempted: string[] = [];
  const ids: string[] = [];
  const signals: AbortSignal[] = [];
  const f = fixture(async () => {
    resolutions++;
    return resolutions <= 2 ? [ipv6, ipv4] : [{ address: '127.0.0.1', family: 4 }];
  }, async input => {
    attempted.push(input.address.address);
    ids.push(input.headers['webhook-id']!);
    signals.push(input.signal);
    if (input.address.family === 6) throw new ConnectionFailure();
    return 204;
  });
  await f.create();
  await f.fanOut();
  await f.service.runDelivery(f.delivery());
  expect(attempted).toEqual([ipv6.address, ipv4.address]);
  expect(resolutions).toBe(2);
  expect(ids).toEqual([f.delivery().deliveryId, f.delivery().deliveryId]);
  expect(signals[0]).toBe(signals[1]);
  expect(f.warnings).toEqual([]);
});

it('never tries even a public address if another DNS answer is private', async () => {
  let resolutions = 0;
  const attempted: string[] = [];
  const f = fixture(async () => ++resolutions === 1 ? [ipv4] : [ipv6, ipv4, { address: '127.0.0.1', family: 4 }],
    async input => { attempted.push(input.address.address); return 204; });
  await f.create();
  await f.fanOut();
  await expect(f.service.runDelivery(f.delivery())).rejects.toMatchObject({ code: 'webhook_url_not_allowed' });
  expect(attempted).toEqual([]);
  expect(f.warnings[0]?.fields?.reason).toBe('address_check_failed');
});

it('stops after a failure that may have reached a receiver', async () => {
  const attempted: string[] = [];
  const f = fixture(async () => [ipv6, ipv4], async input => {
    attempted.push(input.address.address);
    throw new Error('Connection reset after sending');
  });
  await f.create();
  await f.fanOut();
  await expect(f.service.runDelivery(f.delivery())).rejects.toMatchObject({ code: 'unavailable' });
  expect(attempted).toEqual([ipv6.address]);
});
