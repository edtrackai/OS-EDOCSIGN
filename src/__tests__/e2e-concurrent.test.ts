import { expect, it } from 'vitest';
import pg from 'pg';
import { databaseUrl } from '../store/__tests__/database.js';
import { freePort, integration, until } from './integration-fixture.js';
import { signFromLink, verifyWebhook } from '../../examples/outside-client/client.mjs';

it.skipIf(!databaseUrl)('two services process each queued job once', async () => {
  const f = await integration();
  const admin = new pg.Client({ connectionString: f.db.adminUrl });
  try {
    const first = await f.start();
    await f.start(true, await freePort());
    const { client } = await f.account(first);
    const endpoint = await client.addWebhook('https://example.com/hook', ['request.sent', 'request.viewed', 'request.signer_signed', 'request.completed']);
    const request = await f.request(client);
    await signFromLink(await until(() => f.mailbox('signer@example.com')));
    await admin.connect();
    await until(async () => {
      const current = await client.getRequest(request.id);
      const { rows } = await admin.query('SELECT count(*)::int AS count FROM esign.jobs');
      return current.status === 'completed' && rows[0]?.count === 0 ? true : undefined;
    });
    expect(new Set(f.mail.map(message => message.messageId)).size).toBe(f.mail.length);
    expect(f.mail).toHaveLength(2);
    const events = f.deliveries.map(delivery => verifyWebhook({ secret: endpoint.secret, ...delivery }));
    expect(events.map(event => event.type).sort()).toEqual(['request.completed', 'request.sent', 'request.signer_signed', 'request.viewed']);
    expect(new Set(f.deliveries.map(delivery => delivery.headers['webhook-id'])).size).toBe(4);
  } finally { await admin.end(); await f.close(); }
}, 45_000);
