import { verifyWebhook } from '../../../examples/outside-client/client.mjs';
import { expect, it } from 'vitest';
import type { Transport } from '../network.js';
import { fixture } from './fake.js';

it('reports an unreadable current secret and resumes delivery after rotation under a new key', async () => {
  const sent: Parameters<Transport>[0][] = [];
  const f = fixture(undefined, async input => { sent.push(input); return 204; });
  const original = await f.create();
  await f.fanOut();
  const restarted = f.makeService();
  const fields = { accountId: f.caller.accountId, endpointId: original.id, deliveryId: f.delivery().deliveryId };
  await expect(restarted.runDelivery(f.delivery())).rejects.toMatchObject({ code: 'EWHSEC_CURRENT_UNREADABLE' });
  expect(sent).toHaveLength(0);
  expect(f.warnings).toEqual([{ message: 'webhook_delivery_failed', fields: { ...fields, reason: 'current_secret_unreadable', error:expect.any(Error) } }]);
  const rotated = await restarted.rotateSecret(f.caller, original.id, { revokePrevious: false });
  await restarted.runDelivery(f.delivery());
  expect(verifyWebhook({ secret: rotated.secret, headers: sent[0]!.headers, rawBody: sent[0]!.body, now: f.now() })).toEqual(f.event);
  expect(sent[0]!.headers['webhook-signature']!.split(' ')).toHaveLength(1);
  expect(f.warnings[1]).toEqual({ message: 'webhook_previous_secret_unreadable', fields });
  expect(JSON.stringify(f.warnings)).not.toContain(original.secret);
  expect(JSON.stringify(f.warnings)).not.toContain(rotated.secret);
});

it('revokes both previous secrets immediately even during an active overlap', async () => {
  const sent: Parameters<Transport>[0][] = [];
  const f = fixture(undefined, async input => { sent.push(input); return 204; });
  const original = await f.create();
  const overlapping = await f.service.rotateSecret(f.caller, original.id, { revokePrevious: false });
  await expect(f.service.rotateSecret(f.caller, original.id, { revokePrevious: false })).rejects.toMatchObject({ code: 'invalid_state' });
  const revoked = await f.service.rotateSecret(f.caller, original.id, { revokePrevious: true });
  expect(f.records.get(original.id)).toMatchObject({ previousSecretCiphertext: null, previousSecretExpiresAt: null });
  await f.fanOut();
  await f.service.runDelivery(f.delivery());
  const verify = (secret: string) => verifyWebhook({ secret, headers: sent[0]!.headers, rawBody: sent[0]!.body, now: f.now() });
  expect(verify(revoked.secret)).toEqual(f.event);
  expect(() => verify(original.secret)).toThrow();
  expect(() => verify(overlapping.secret)).toThrow();
});
