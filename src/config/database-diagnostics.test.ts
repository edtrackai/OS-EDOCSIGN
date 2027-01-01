import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { expect, test } from 'vitest';
import { database, databaseUrl } from '../store/__tests__/database.js';
import { connectStore } from '../index.js';
import { readConfig } from './index.js';

test.skipIf(!databaseUrl)('database startup distinguishes older and uninitialised schemas', async () => {
  const db=await database();
  const config=readConfig({
    DATABASE_URL:db.serviceUrl,BASE_URL:'http://localhost:3000',
    LINK_KEY:randomBytes(32).toString('base64'),
    WEBHOOK_ENCRYPTION_KEY:randomBytes(32).toString('base64'),
    PROOF_SIGNING_KEY:randomBytes(32).toString('base64'),
    SMTP_HOST:'localhost',SMTP_FROM:'sender@example.com',
  });
  const admin=new pg.Client({connectionString:db.adminUrl});
  await admin.connect();
  try {
    await admin.query('UPDATE esign.schema_version SET version=0');
    await expect(connectStore(config)).rejects.toThrow('DATABASE_URL database is older than this version');
    await admin.query('DELETE FROM esign.schema_version');
    await expect(connectStore(config)).rejects.toThrow('DATABASE_URL database is not set up yet');
  }finally{
    await admin.end();
    await db.close();
  }
});
