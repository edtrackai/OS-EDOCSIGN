import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { databaseUrl } from '../../store/__tests__/database.js';
import { batchFixture } from './fixture.js';

type Fixture = Awaited<ReturnType<typeof batchFixture>>;
/** A process of its own takes the next row, and is ended by force in the middle of it. */
async function dieAt(f: Fixture, step: string) {
  const child = fork(fileURLToPath(new URL('./batch-child.mjs', import.meta.url)), [], { execArgv: ['--experimental-transform-types'], stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    env: { ...process.env, TEST_CHILD_DATABASE: f.db.serviceUrl, TEST_CHILD_LINK_KEY: f.linkKey.toString('hex'), TEST_CHILD_STEP: step, TEST_CHILD_NOW: f.now().toISOString() } });
  const ended = new Promise(resolve => child.once('exit', resolve));
  const held = await Promise.race([new Promise(resolve => child.once('message', resolve)), ended.then(() => 'ended too early')]);
  child.kill('SIGKILL');
  await ended;
  expect(held).toBe('held');
  // Nobody renews its lease any more.
  await f.query("UPDATE esign.jobs SET lease=now()-interval '1 second' WHERE lease IS NOT NULL");
}

test.skipIf(!databaseUrl).each(['planned', 'filled', 'saved', 'committed'])('a process that ends at the step "%s" leaves exactly one document for each row', async step => {
  const f = await batchFixture();
  try {
    const batch = await f.run(f.caller, f.rows(3));
    await dieAt(f, step);
    expect(await f.made(batch.id)).toEqual(step === 'committed' ? [1] : []);
    await f.work();
    expect([await f.made(batch.id), (await f.batches.get(f.caller, batch.id)).counts, await f.chains(batch.id)]).toEqual([[1, 2, 3], { waiting: 0, sent: 3, failed: 0 }, 0]);
    // The template's own PDF and one for each row, so nothing was left behind.
    expect((await f.query('SELECT count(*)::int AS n FROM esign.documents'))[0].n).toBe(4);
    await f.work(['invite_signer']);
    expect(f.mail.map(message => message.to.email)).toEqual(['tenant1@example.com', 'tenant2@example.com', 'tenant3@example.com']);
  } finally { await f.close(); }
}, 60_000);

test.skipIf(!databaseUrl)('a row that ended the process three times is left out, and the others go out', async () => {
  const f = await batchFixture();
  try {
    const batch = await f.run(f.caller, f.rows(3));
    for (let n = 0; n < 3; n++) await dieAt(f, 'planned');
    await f.work();
    expect(await f.made(batch.id)).toEqual([2, 3]);
    expect(await f.query("SELECT row,reason FROM esign.batch_rows WHERE state='failed'")).toEqual([{ row: 1, reason: 'interrupted' }]);
  } finally { await f.close(); }
}, 60_000);
