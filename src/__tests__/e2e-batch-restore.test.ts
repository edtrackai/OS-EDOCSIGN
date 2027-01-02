import pg from 'pg';
import { expect, it } from 'vitest';
import { waiting } from '../cli/server/database.js';
import { SENDER_CONFIRMATION_MANY } from '../contract/index.js';
import { databaseUrl } from '../store/__tests__/database.js';
import { integration, until } from './integration-fixture.js';

it.skipIf(!databaseUrl)('after a restore no batch goes on by itself, and somebody can send the rest', async () => {
  const f = await integration({ ACCOUNT_EMAILS_PER_DAY: '10' }), environment = { ...process.env }, admin = new pg.Client({ connectionString: f.db.adminUrl });
  process.env.ADMIN_DATABASE_URL = f.db.adminUrl;
  await admin.connect();
  const tables = (await admin.query("SELECT tablename FROM pg_tables WHERE schemaname='esign' ORDER BY 1")).rows.map(({ tablename }) => tablename as string);
  const copy = async (from: string, to: string) => {
    await admin.query('BEGIN; SET LOCAL session_replication_role=replica;');
    for (const table of tables) await admin.query(from === 'esign' ? `CREATE TABLE ${to}.${table} AS TABLE ${from}.${table}` : `DELETE FROM ${to}.${table}; INSERT INTO ${to}.${table} OVERRIDING SYSTEM VALUE SELECT * FROM ${from}.${table}`);
    await admin.query('COMMIT');
  };
  const to = () => f.mail.map(({ to }) => to.email).sort(), people = (...numbers: number[]) => numbers.map(n => `tenant${n}@example.com`);
  try {
    let service = await f.start();
    const { client } = await f.account(service), document = await client.uploadPdf(f.bytes, 'Letter.pdf');
    const template = await client.createTemplate({ name: 'Yearly letter', documentId: document.id, title: 'Yearly letter', roles: [{ key: 'tenant', label: 'Tenant', order: 1 }], placement: { mode: 'signature_page' } });
    const senderConfirmation = { version: SENDER_CONFIRMATION_MANY.version, accepted: true as const, confirmedBy: 'Olga Office' };
    const made = await client.createBatch({ template: { id: template.id, version: 1 }, senderName: 'Example', senderConfirmation, rows: Array.from({ length: 8 }, (_, n) => ({ people: [{ role: 'tenant', name: 'Tenant', email: `tenant${n}@example.com` }] })) });
    const batch = made.batch!, now = () => client.getBatch(batch.id);
    // Half of the day's emails are gone after five rows, and the backup is made there.
    await until(async () => (await now()).waiting && f.mail.length === 5 || undefined);
    await f.stop(service);
    await admin.query('CREATE SCHEMA backup');
    await copy('esign', 'backup');

    // The old server sends the others after the backup was made.
    f.config.accountEmailsPerDay = 1000;
    service = await f.start();
    await client.stopBatch(batch.id);
    await client.continueBatch(batch.id, senderConfirmation);
    await until(async () => (await now()).status === 'finished' && f.mail.length === 8 || undefined);
    expect(to()).toEqual(people(0, 1, 2, 3, 4, 5, 6, 7));
    await f.stop(service);
    await copy('backup', 'esign');
    f.mail.length = 0;

    service = await f.start(true, undefined, true);
    expect(await now()).toMatchObject({ status: 'stopped', stoppedFor: 'restored', counts: { waiting: 3, sent: 5 } });
    expect((await waiting()).filter(line => line.includes('many people'))).toEqual(['  stopped: Yearly letter to many people, by Olga Office: 3 of 8 documents not sent. Only this person or software can send the rest.']);
    await f.stop(service);

    // Now it may send again. A batch that still ran would be found by the worker and go on.
    service = await f.start();
    await new Promise(resolve => setTimeout(resolve, 3000));
    expect([to(), (await client.listRequests()).data.length]).toEqual([[], 5]);
    // One that somebody sent while nothing may go out does go on, so it is in the list too.
    await f.stop(service);
    service = await f.start(true, undefined, true);
    await client.continueBatch(batch.id, senderConfirmation);
    expect((await waiting()).at(-1)).toBe('  3 documents of Yearly letter to many people, by Olga Office: they go out by themselves, one after another');
    await f.stop(service);
    service = await f.start();
    await until(async () => (await now()).status === 'finished' && f.mail.length >= 3 || undefined);
    // Whoever had it before the backup gets nothing again.
    expect(to()).toEqual(people(5, 6, 7));
    expect((await waiting()).filter(line => line.includes('many people'))).toEqual([]);
  } finally { process.env = environment; await admin.end(); await f.close(); }
}, 90_000);
