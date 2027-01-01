import { verifyWebhook } from '../../../examples/outside-client/client.mjs';
import { expect, it } from 'vitest';
import { fixture } from './fake.js';
import type { Transport } from '../network.js';
import { retryDelaySeconds } from '../index.js';

it('queues once, signs exact bytes and overlaps rotation for 24 hours', async () => {
  const sent: Parameters<Transport>[0][] = [];
  const f = fixture(undefined, async input => { sent.push(input); return 201; });
  const endpoint = await f.create();
  expect(Buffer.from(endpoint.secret.slice(6), 'base64')).toHaveLength(32);
  expect(await f.service.listEndpoints(f.caller)).toEqual([
    { id: endpoint.id, url: endpoint.url, events: endpoint.events, createdAt: endpoint.createdAt },
  ]);
  await f.fanOut();
  await f.fanOut();
  expect(f.jobs).toHaveLength(1);
  await f.service.runDelivery(f.delivery());
  const rotated = await f.service.rotateSecret(f.caller, endpoint.id, { revokePrevious: false });
  await f.service.runDelivery(f.delivery());
  f.advance(86_400_000);
  await f.service.runDelivery(f.delivery());
  const verify = (secret: string, input: Parameters<Transport>[0]) => verifyWebhook({
    secret, headers: input.headers, rawBody: input.body,
    now: Number(input.headers['webhook-timestamp']) * 1000,
  });
  expect(verify(endpoint.secret, sent[0]!)).toEqual(f.event);
  expect(verify(endpoint.secret, sent[1]!)).toEqual(f.event);
  expect(verify(rotated.secret, sent[1]!)).toEqual(f.event);
  expect(verify(rotated.secret, sent[2]!)).toEqual(f.event);
  expect(() => verify(endpoint.secret, sent[2]!)).toThrow();
  expect(sent.map(item => item.headers['webhook-id'])).toEqual(Array(3).fill(f.delivery().deliveryId));
  expect(JSON.parse(sent[0]!.body.toString())).toEqual(f.event);
});

it('isolates accounts and rejects modified or transplanted ciphertext', async () => {
  const f = fixture();
  const endpoint = await f.create();
  const otherEndpoint = await f.create(f.other);
  await expect(f.service.rotateSecret(f.other, endpoint.id, { revokePrevious: false })).rejects.toMatchObject({ code: 'not_found' });
  await expect(f.service.deleteEndpoint(f.other, endpoint.id)).rejects.toMatchObject({ code: 'not_found' });
  await f.fanOut();
  expect(f.jobs).toHaveLength(1);
  const record = f.records.get(endpoint.id)!;
  const original = record.secretCiphertext;
  record.secretCiphertext = f.records.get(otherEndpoint.id)!.secretCiphertext;
  await expect(f.service.runDelivery(f.delivery())).rejects.toMatchObject({ code: 'EWHSEC_CURRENT_UNREADABLE' });
  const bytes = Buffer.from(original, 'base64');
  bytes[30] = bytes[30]! ^ 1;
  record.secretCiphertext = bytes.toString('base64');
  await expect(f.service.runDelivery(f.delivery())).rejects.toMatchObject({ code: 'EWHSEC_CURRENT_UNREADABLE' });
  await f.service.deleteEndpoint(f.caller, endpoint.id);
  await expect(f.service.runDelivery(f.delivery())).resolves.toBeUndefined();
});

it('pins the delivery address, rechecks DNS and rejects redirects', async () => {
  let calls = 0;
  let address = '';
  const f = fixture(async () => [{ address: ++calls <= 2 ? '8.8.8.8' : '127.0.0.1', family: 4 }],
    async input => { address = input.address.address; return 302; });
  await f.create();
  await f.fanOut();
  await expect(f.service.runDelivery(f.delivery())).rejects.toMatchObject({ code: 'unavailable' });
  expect(address).toBe('8.8.8.8');
  await expect(f.service.runDelivery(f.delivery())).rejects.toMatchObject({ code: 'webhook_url_not_allowed' });
});

it('retries over about three days with bounded jitter', () => {
  const delays = Array.from({ length: 9 }, (_, i) => retryDelaySeconds(i + 1)!);
  expect(delays.every(delay => delay > 0)).toBe(true);
  const total = delays.reduce((a, b) => a + b, 0);
  expect(total).toBeGreaterThan(2.5 * 86400);
  expect(total).toBeLessThan(3.5 * 86400);
  expect(retryDelaySeconds(10)).toBeNull();
  expect(retryDelaySeconds(0)).toBeNull();
});
