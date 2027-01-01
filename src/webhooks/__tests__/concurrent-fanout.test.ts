import { randomBytes } from 'node:crypto';
import { expect, it } from 'vitest';
import { ID_PREFIX, type Caller, type WebhookEvent } from '../../contract/index.js';
import { database, databaseUrl } from '../../store/__tests__/database.js';
import { createWebhookService } from '../index.js';

it.skipIf(!databaseUrl)('two workers fan out once and lease the delivery to only one worker', async () => {
  const db = await database();
  try {
    const caller: Caller = { accountId: 'acc_' + 'a'.repeat(26), apiKeyId: 'key_' + 'a'.repeat(26), scopes: ['webhooks:manage'] };
    const options = {
      store: db.store, clock: { now: () => new Date() },
      ids: { next: (kind: keyof typeof ID_PREFIX) => ID_PREFIX[kind] + '_' + randomBytes(13).toString('hex') },
      logger: { info() {}, warn() {}, error() {} }, encryptionKey: randomBytes(32),
      resolver: async () => [{ address: '8.8.8.8', family: 4 }],
    };
    const one = createWebhookService(options);
    const two = createWebhookService(options);
    const endpoint = await one.createEndpoint(caller, { url: 'https://example.com/hooks', events: ['request.sent'] });
    const event: WebhookEvent = {
      id: 'evt_' + 'a'.repeat(26), type: 'request.sent', occurredAt: new Date().toISOString(),
      data: { requestId: 'req_' + 'a'.repeat(26), status: 'in_progress', signerId: null, metadata: {} },
    };
    const job = { kind: 'fan_out_event' as const, accountId: caller.accountId, event };
    await Promise.all([one.runFanOut(job), two.runFanOut(job)]);
    const claims = (await Promise.all([
      db.store.system.claimJobs(1, 600, ['deliver_event']),
      db.store.system.claimJobs(1, 600, ['deliver_event']),
    ])).flat();
    expect(claims).toHaveLength(1);
    expect(claims[0]!.job).toMatchObject({ kind: 'deliver_event', endpointId: endpoint.id, event });
    const former = await Promise.allSettled([
      one.rotateSecret(caller, endpoint.id, { revokePrevious: false }),
      two.rotateSecret(caller, endpoint.id, { revokePrevious: false }),
    ]);
    expect(former.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(former.find(result => result.status === 'rejected')).toMatchObject({ reason: { code: 'invalid_state' } });
  } finally {
    await db.close();
  }
});
