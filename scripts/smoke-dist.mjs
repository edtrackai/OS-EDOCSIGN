import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { stat } from 'node:fs/promises';
import pg from 'pg';
import { startService } from '../dist/index.js';
import { readConfig } from '../dist/config/index.js';

const output = execFileSync(process.execPath, ['dist/index.js', '--help'], { encoding: 'utf8' });
assert.match(output, /create-account/);
for (const file of ['pdf/DejaVuSans.ttf', 'pdf/engine.mjs', 'pdf/page-words.mjs', 'page/client/index.html', 'page/client/sign.js']) {
  assert.ok((await stat('dist/' + file)).size > 0);
}
const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl) throw new Error('TEST_DATABASE_URL is required to start the built service');
const suffix = randomBytes(8).toString('hex');
const name = 'dist_' + suffix;
const role = 'service_' + suffix;
const password = randomBytes(24).toString('hex');
const admin = new pg.Client({ connectionString: databaseUrl });
await admin.connect();
let databaseCreated = false, roleCreated = false;
try {
  await admin.query(`CREATE ROLE ${role} LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD '${password}'`);
  roleCreated = true;
  await admin.query(`CREATE DATABASE ${name}`);
  databaseCreated = true;
  const adminUrl = new URL(databaseUrl);
  adminUrl.pathname = '/' + name;
  const serviceUrl = new URL(adminUrl);
  serviceUrl.username = role;
  serviceUrl.password = password;
  execFileSync(process.execPath, ['dist/index.js', 'migrate'], {
    env: { ...process.env, ADMIN_DATABASE_URL: adminUrl.toString(), DATABASE_URL: serviceUrl.toString() },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  const socket = createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const { port } = socket.address();
  await new Promise(resolve => socket.close(resolve));
  const config = readConfig({
    DATABASE_URL: serviceUrl.toString(), BASE_URL: `http://localhost:${port}`, PORT: String(port),
    LINK_KEY: randomBytes(32).toString('base64'), WEBHOOK_ENCRYPTION_KEY: randomBytes(32).toString('base64'), PROOF_SIGNING_KEY: randomBytes(32).toString('base64'),
    SMTP_HOST: 'localhost', SMTP_FROM: 'sender@example.com',
  });
  const service = await startService(config);
  try {
    for (const path of ['/healthz', '/readyz', '/openapi.json', '/assets/page.css', '/assets/pdf/pdf.worker.mjs']) {
      assert.equal((await fetch(new URL(path, config.baseUrl))).status, 200);
    }
  } finally { await service.close(); }
} finally {
  if (databaseCreated) await admin.query(`DROP DATABASE ${name}`);
  if (roleCreated) await admin.query(`DROP ROLE ${role}`);
  await admin.end();
}
