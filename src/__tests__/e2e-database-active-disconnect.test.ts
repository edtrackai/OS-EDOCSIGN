import { expect, it } from 'vitest';
import pg from 'pg';
import { databaseUrl } from '../store/__tests__/database.js';
import { integration, until } from './integration-fixture.js';

it.skipIf(!databaseUrl)('returns a retryable unavailability error when PostgreSQL drops an active API query', async () => {
  const f = await integration();
  const admin = new pg.Client({ connectionString: f.db.adminUrl });
  try {
    const service = await f.start(false);
    const { client, apiKey } = await f.account(service);
    const request = await f.request(client);
    await admin.connect();
    await admin.query('BEGIN');
    await admin.query('LOCK TABLE esign.requests IN ACCESS EXCLUSIVE MODE');
    const response = fetch(`${f.config.baseUrl}/v1/signature-requests/${request.id}`, {
      headers: { authorization: `Bearer ${apiKey}` },
    });
    try {
      const pid = await until(async () => {
        await admin.query('SELECT pg_stat_clear_snapshot()');
        const { rows } = await admin.query(`SELECT pid FROM pg_stat_activity
          WHERE application_name='integration-service' AND datname=current_database()
          AND wait_event_type='Lock' AND query LIKE 'SELECT data FROM esign.requests%'`);
        return rows[0]?.pid as number | undefined;
      });
      await admin.query('SELECT pg_terminate_backend($1)', [pid]);
    } finally {
      await admin.query('ROLLBACK');
    }
    const reply = await response;
    const body = await reply.json();
    expect((await client.getRequest(request.id)).id).toBe(request.id);
    expect(reply.status).toBe(503);
    expect(body).toMatchObject({ error: { code: 'unavailable' } });
    expect(reply.headers.get('retry-after')).toBeTruthy();
  } finally {
    await admin.end();
    await f.close();
  }
}, 45_000);
