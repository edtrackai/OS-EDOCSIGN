import { createHmac, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import pg from 'pg';
import { expect, test } from 'vitest';
import { createPostgresBlobStore, createPostgresStore, migrate, SCHEMA_VERSION } from '../index.js';
import { databaseUrl } from './database.js';
import { freePort, until } from '../../__tests__/integration-fixture.js';
import { startService } from '../../index.js';
import { readConfig } from '../../config/index.js';
import { createLogger } from '../../config/logger.js';
import { pageUrl, type EmailMessage, type SignatureRequest } from '../../contract/index.js';
import { createClient, sha256, signFromLink } from '../../../examples/outside-client/client.mjs';

// Written by the published service itself, not by hand: one finished request, one half signed and one draft.
const saved = JSON.parse(readFileSync(new URL('./upgrade/version-3.json', import.meta.url), 'utf8')) as {
  keys: Record<string, string>; accountId: string; apiKey: string; completed: SignatureRequest; open: SignatureRequest; draft: SignatureRequest;
};
const dump = gunzipSync(readFileSync(new URL('./upgrade/version-3.sql.gz', import.meta.url))).toString('utf8');

test.skipIf(!databaseUrl)('a database with real documents is upgraded in place, and everything in it still works', async () => {
  const suffix = randomBytes(8).toString('hex'), name = 'upgrade_' + suffix, role = 'service_' + suffix, password = randomBytes(24).toString('hex');
  const admin = new pg.Client({ connectionString: databaseUrl });
  await admin.connect();
  await admin.query(`CREATE ROLE ${role} LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD '${password}'`);
  await admin.query(`CREATE DATABASE ${name}`);
  const url = new URL(databaseUrl!);
  url.pathname = '/' + name;
  const loader = new pg.Client({ connectionString: url.toString() });
  await loader.connect();
  let service: Awaited<ReturnType<typeof startService>> | undefined;
  try {
    await loader.query(dump.split('\n').filter(line => !line.startsWith('\\')).join('\n'));
    await loader.end();
    const migration = new pg.Client({ connectionString: url.toString() });
    await migration.connect();
    const tables = ['accounts', 'keys', 'documents', 'requests', 'endpoints', 'evidence', 'jobs', 'idempotency', 'blobs', 'email_allowances', 'deletions'];
    const contents = async () => {
      const result: Record<string, { sum: string; rows: number }> = {};
      for (const table of tables)
        result[table] = (await migration.query(`SELECT coalesce(md5(string_agg(t::text,'|' ORDER BY t::text)),'') AS sum, count(*)::int AS rows FROM esign.${table} t`)).rows[0];
      return result;
    };
    const before = await contents();
    expect((await migration.query('SELECT version FROM esign.schema_version')).rows[0].version).toBe(3);
    expect(before.requests?.rows).toBe(3);
    url.username = role; url.password = password;
    await expect(createPostgresStore(url.toString())).rejects.toThrow();
    const cursorKey = (await migration.query('SELECT cursor_key FROM esign.schema_version')).rows[0].cursor_key;
    await migrate(migration, role);
    // A second run, as after an interrupted deployment, changes nothing either.
    await migrate(migration, role);
    expect(await contents()).toEqual(before);
    expect((await migration.query('SELECT version,cursor_key FROM esign.schema_version')).rows[0]).toEqual({ version: SCHEMA_VERSION, cursor_key: cursorKey });
    await migration.end();
    await (await createPostgresBlobStore(url.toString())).close();

    const port = await freePort(), mail: EmailMessage[] = [];
    const config = readConfig({ ...saved.keys, DATABASE_URL: url.toString(), BASE_URL: `http://localhost:${port}`, PORT: String(port), SMTP_HOST: 'localhost', SMTP_FROM: 'sender@example.com' });
    // Keep the request from 2 January 2027 open however long after that day the test runs.
    const clockShift = new pg.Client({ connectionString: new URL('/' + name, databaseUrl).toString() });
    await clockShift.connect();
    await clockShift.query("UPDATE esign.requests SET data=jsonb_set(data,'{request,expiresAt}',to_jsonb($2::text)) WHERE id=$1", [saved.open.id, new Date(Date.now() + 86_400_000).toISOString()]);
    await clockShift.end();
    service = await startService(config, { logger: createLogger(() => {}), mailer: { async send(message) { mail.push(message); } } });
    const client = createClient({ baseUrl: config.baseUrl, apiKey: saved.apiKey });
    expect(await client.getRequest(saved.completed.id)).toEqual(saved.completed);
    for (const file of ['original', 'presented', 'sealed', 'certificate', 'proof'] as const) {
      const response = await fetch(`${config.baseUrl}/v1/signature-requests/${saved.completed.id}/files/${file}`, { headers: { authorization: 'Bearer ' + saved.apiKey } });
      expect(sha256(new Uint8Array(await response.arrayBuffer()))).toBe(saved.completed.hashes[file]);
    }
    // The second person signs with the link they got before the upgrade.
    const second = saved.open.signers[1]!;
    const token = createHmac('sha256', config.linkKey).update(`${saved.open.id}.${second.id}.1`).digest('base64url');
    await signFromLink(pageUrl(config.baseUrl, 'sign', saved.open.id, token));
    const done = await until(async () => { const r = await client.getRequest(saved.open.id); return r.status === 'completed' ? r : undefined; });
    expect(done.hashes.sealed).toMatch(/^[0-9a-f]{64}$/);
    await client.sendRequest(saved.draft.id);
    await until(() => mail.find(message => message.to.email === 'dan@example.com'));
  } finally {
    await service?.close();
    await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
    await admin.query(`DROP ROLE ${role}`);
    await admin.end();
  }
}, 60_000);
