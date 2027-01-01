import { expect, it } from 'vitest';
import pg from 'pg';
import { databaseUrl } from '../store/__tests__/database.js';
import { integration, until } from './integration-fixture.js';

it.skipIf(!databaseUrl)('recovers when PostgreSQL drops both service pools', async () => {
  const f = await integration();
  const admin = new pg.Client({ connectionString: f.db.adminUrl });
  try {
    const service = await f.start(false);
    const { client } = await f.account(service);
    const request = await f.request(client);
    await admin.connect();
    const ended = await admin.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name='integration-service' AND datname=current_database()");
    expect(ended.rowCount).toBeGreaterThanOrEqual(2);
    await until(() => f.logs.some(line => line.includes('database_idle_connection_failed')) && f.logs.some(line => line.includes('blob_idle_connection_failed')) ? true : undefined);
    expect((await client.getRequest(request.id)).id).toBe(request.id);
    const again = await f.request(client, 'second@example.com');
    expect(again.status).toBe('in_progress');
  } finally { await admin.end(); await f.close(); }
}, 45_000);
