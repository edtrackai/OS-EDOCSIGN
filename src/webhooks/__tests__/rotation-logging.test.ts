import { verifyWebhook } from '../../../examples/outside-client/client.mjs';
import { expect, it, vi } from 'vitest';
import { EsignError } from '../../contract/index.js';
import { createLogger } from '../../config/logger.js';
import type { Transport } from '../network.js';
import { fixture } from './fake.js';

it('serialises concurrent rotations and only returns a secret that signs', async () => {
  const sent: Parameters<Transport>[0][] = [];
  const f = fixture(undefined, async input => { sent.push(input); return 204; });
  const endpoint = await f.create();
  const results = await Promise.allSettled([
    f.service.rotateSecret(f.caller, endpoint.id, { revokePrevious: false }),
    f.service.rotateSecret(f.caller, endpoint.id, { revokePrevious: false }),
  ]);
  const successes = results.filter(result => result.status === 'fulfilled');
  const failures = results.filter(result => result.status === 'rejected');
  expect(successes).toHaveLength(1);
  expect(failures).toHaveLength(1);
  expect(failures[0]!.reason).toMatchObject({ code: 'invalid_state' });
  await f.fanOut();
  await f.service.runDelivery(f.delivery());
  for (const secret of [endpoint.secret, successes[0]!.value.secret]) {
    expect(verifyWebhook({ secret, headers: sent[0]!.headers, rawBody: sent[0]!.body, now: f.now() })).toEqual(f.event);
  }
});

it('logs fixed failure details only, even when a transport error contains secrets', async () => {
  const sensitive = 'private-path-and-query';
  const sent: Parameters<Transport>[0][] = [];
  let failure = false;
  let secret = '';
  const f = fixture(undefined, async input => {
    sent.push(input);
    if (failure) throw new Error(secret + input.url.href + input.headers['webhook-signature'] + input.body);
    return 503;
  });
  const endpoint = await f.service.createEndpoint(f.caller, {
    url: 'https://example.com/' + sensitive + '?token=' + sensitive, events: ['request.sent'],
  });
  secret = endpoint.secret;
  await f.fanOut();
  await expect(f.service.runDelivery(f.delivery())).rejects.toMatchObject({ code: 'unavailable' });
  failure = true;
  await expect(f.service.runDelivery(f.delivery())).rejects.toMatchObject({ code: 'unavailable' });
  const fields = { accountId: f.caller.accountId, endpointId: endpoint.id, deliveryId: f.delivery().deliveryId };
  expect(f.warnings).toEqual([
    { message: 'webhook_delivery_failed', fields: { ...fields, status: 503 } },
    { message: 'webhook_delivery_failed', fields: { ...fields, reason: 'delivery_failed', error:expect.any(Error) } },
  ]);
  const lines:string[]=[];const logger=createLogger(line=>lines.push(line));
  for(const warning of f.warnings)logger.warn(warning.message,warning.fields);
  const logs=lines.join('\n');
  for (const value of [secret, sensitive, sent[0]!.headers['webhook-signature']!, sent[0]!.body.toString()]) {
    expect(logs).not.toContain(value);
  }
});

it('retains database unavailability while preparing a webhook delivery',async()=>{
  const f=fixture();await f.create();await f.fanOut();
  const original=f.store.forAccount.bind(f.store);
  const unavailable=new EsignError('unavailable');
  const calls=vi.spyOn(f.store,'forAccount');
  calls.mockImplementationOnce(original).mockRejectedValueOnce(unavailable);
  await expect(f.service.runDelivery(f.delivery())).rejects.toBe(unavailable);
  const lines:string[]=[];const logger=createLogger(line=>lines.push(line));
  for(const warning of f.warnings)logger.warn(warning.message,warning.fields);
  expect(JSON.parse(lines.at(-1)!)).toMatchObject({message:'webhook_delivery_failed',reason:'delivery_failed',code:'unavailable'});
});
