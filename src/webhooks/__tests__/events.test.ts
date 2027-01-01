import { verifyWebhook } from '../../../examples/outside-client/client.mjs';
import { expect, it } from 'vitest';
import { WebhookEventSchema } from '../../contract/index.js';
import type { Job } from '../../contract/index.js';
import type { Transport } from '../network.js';
import { fixture } from './fake.js';

it('delivers document-viewed and completion-failed events unchanged, including out-of-order arrival', async () => {
  const sent: Parameters<Transport>[0][] = [];
  const f = fixture(undefined, async input => { sent.push(input); return 204; });
  const endpoint = await f.service.createEndpoint(f.caller, {
    url: 'https://example.com/hooks', events: ['request.viewed', 'request.completion_failed'],
  });
  await f.create();
  const viewed = WebhookEventSchema.parse({
    ...f.event, type: 'request.viewed', data: { ...f.event.data, signerId: 'sgn_' + 'a'.repeat(26) },
  });
  f.advance(1000);
  const failed = WebhookEventSchema.parse({
    ...f.event, id: 'evt_' + 'b'.repeat(26), type: 'request.completion_failed',
    occurredAt: new Date(f.now()).toISOString(), data: { ...f.event.data, status: 'completing' },
  });
  for (const event of [viewed, failed]) {
    await f.service.runFanOut({ kind: 'fan_out_event', accountId: f.caller.accountId, event });
  }
  expect(f.jobs).toHaveLength(2);
  for (const job of [...f.jobs].reverse()) {
    await f.service.runDelivery(job as Extract<Job, { kind: 'deliver_event' }>);
  }
  const received = sent.map(input => verifyWebhook({
    secret: endpoint.secret, headers: input.headers, rawBody: input.body, now: f.now(),
  }));
  expect(received).toEqual([failed, viewed]);
});
