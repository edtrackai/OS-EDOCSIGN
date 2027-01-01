import { verifyWebhook } from '../../../examples/outside-client/client.mjs';
import { expect, it } from 'vitest';
import { fixture } from './fake.js';
import { ConnectionFailure, type Transport } from '../network.js';

function duringResolution() {
  let calls = 0;
  let resume!: () => void;
  let entered!: () => void;
  const resolving = new Promise<void>(resolve => { entered = resolve; });
  const paused = new Promise<void>(resolve => { resume = resolve; });
  const sent: Parameters<Transport>[0][] = [];
  const f = fixture(async () => {
    if (++calls === 2) {
      entered();
      await paused;
    }
    return [{ address: '8.8.8.8', family: 4 }];
  }, async input => { sent.push(input); return 204; });
  return { ...f, resolving, resume, sent };
}

it('does not send when the endpoint was deleted during address resolution', async () => {
  const f = duringResolution();
  const endpoint = await f.create();
  await f.fanOut();
  const delivery = f.service.runDelivery(f.delivery());
  await f.resolving;
  await f.service.deleteEndpoint(f.caller, endpoint.id);
  f.resume();
  await delivery;
  expect(f.sent).toHaveLength(0);
});

it('uses the current signing secret when rotation finishes during resolution', async () => {
  const f = duringResolution();
  const endpoint = await f.create();
  await f.fanOut();
  const delivery = f.service.runDelivery(f.delivery());
  await f.resolving;
  const rotation = await f.service.rotateSecret(f.caller, endpoint.id, { revokePrevious: false });
  f.resume();
  await delivery;
  expect(verifyWebhook({ secret: rotation.secret, headers: f.sent[0]!.headers, rawBody: f.sent[0]!.body, now: f.now() })).toEqual(f.event);
});

it('does not use a revoked secret on a later connection attempt', async () => {
  let resume!: () => void;
  let entered!: () => void;
  const connecting = new Promise<void>(resolve => { entered = resolve; });
  const paused = new Promise<void>(resolve => { resume = resolve; });
  const sent: Parameters<Transport>[0][] = [];
  const f = fixture(async () => [
    { address: '2606:4700::1111', family: 6 }, { address: '8.8.8.8', family: 4 },
  ], async input => {
    if (input.address.family === 6) {
      entered();
      await paused;
      throw new ConnectionFailure();
    }
    sent.push(input);
    return 204;
  });
  const endpoint = await f.create();
  await f.fanOut();
  const delivery = f.service.runDelivery(f.delivery());
  await connecting;
  const rotation = await f.service.rotateSecret(f.caller, endpoint.id, { revokePrevious: true });
  resume();
  await delivery;
  const input = sent[0]!;
  const verify = (secret: string) => verifyWebhook({ secret, headers: input.headers, rawBody: input.body, now: f.now() });
  expect(verify(rotation.secret)).toEqual(f.event);
  expect(() => verify(endpoint.secret)).toThrow();
});
