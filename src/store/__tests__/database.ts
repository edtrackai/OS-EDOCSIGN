import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { createPostgresStore, createPostgresBlobStore, migrate } from '../index.js';

export const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl && process.env.CI) throw new Error('TEST_DATABASE_URL is required in CI');

export async function database() {
  const suffix = randomBytes(8).toString('hex');
  const name = 'test_' + suffix;
  const role = 'service_' + suffix;
  const password = randomBytes(24).toString('hex');
  const admin = new pg.Client({connectionString:databaseUrl});
  await admin.connect();
  await admin.query(`CREATE ROLE ${role} LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD '${password}'`);
  await admin.query(`CREATE DATABASE ${name}`);
  const url = new URL(databaseUrl!);
  url.pathname = '/' + name;
  // Nothing is found without its schema, as in the installation. So every test also shows that all names have theirs.
  url.searchParams.set('options', '-c search_path=pg_catalog');
  const migration = new pg.Client({connectionString:url.toString()});
  await migration.connect();
  await migrate(migration,role);
  await migration.end();
  const serviceUrl = new URL(url);
  serviceUrl.username=role;
  serviceUrl.password=password;
  const store = await createPostgresStore(serviceUrl.toString());
  const blobs = await createPostgresBlobStore(serviceUrl.toString());
  const sql = new pg.Client({connectionString:serviceUrl.toString()});
  await sql.connect();
  return {
    store,blobs,sql,adminUrl:url.toString(),serviceUrl:serviceUrl.toString(),role,
    async close() {
      await sql.end();
      await store.close();
      await blobs.close();
      await admin.query(`DROP DATABASE ${name}`);
      await admin.query(`DROP ROLE ${role}`);
      await admin.end();
    },
  };
}

export async function expireLease(adminUrl:string,id:string) {
  const admin=new pg.Client({connectionString:adminUrl});
  await admin.connect();
  try { await admin.query("UPDATE esign.jobs SET lease=clock_timestamp()-interval '1 second' WHERE id=$1",[id]); }
  finally { await admin.end(); }
}
