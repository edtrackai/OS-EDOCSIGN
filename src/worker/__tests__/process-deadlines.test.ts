import { setTimeout as delay } from 'node:timers/promises';
import { expect, it, vi } from 'vitest';
import { databaseUrl } from '../../store/__tests__/database.js';
import { kinds, makeJob, processFixture } from './process-fixture.js';

it.skipIf(!databaseUrl).each(kinds)('a hung %s handler times out, records a failure and frees its worker', async kind => {
  const f = await processFixture();
  try {
    const worker = await f.worker(2, 500);
    await f.enqueue(makeJob(kind, 'req_' + 'a'.repeat(26)));
    worker.tick(kind, 'never');
    await worker.receive('entered');
    expect(await worker.receive('done')).toMatchObject({ claimed: true });
    const [row] = await f.rows();
    expect(row).toMatchObject({ tries: 1, failed: false, lease: null });
    expect(JSON.parse(row.error)).toMatchObject({ code: 'EJOB_TIMEOUT' });
    expect(worker.messages).toContainEqual(expect.objectContaining({ type: 'log', message: 'job_retry', code: 'EJOB_TIMEOUT' }));
    await f.enqueue(makeJob(kind, 'req_' + 'b'.repeat(26)));
    worker.tick(kind);
    expect(await worker.receive('done')).toMatchObject({ claimed: true });
    expect(await f.effects('success')).toBe(1);
  } finally { await f.close(); }
}, 15_000);

it.skipIf(!databaseUrl)('a late return cannot overwrite the recorded timed-out attempt', async () => {
  const f = await processFixture();
  try {
    const worker = await f.worker(2, 300);
    await f.enqueue(makeJob('invite_signer', 'req_' + 'a'.repeat(26)));
    worker.tick('invite_signer', 'late');
    await worker.receive('entered');
    await worker.receive('done');
    const before = await f.rows();
    worker.resume();
    await worker.receive('late_return');
    await delay(100);
    expect(await f.rows()).toEqual(before);
    expect(JSON.parse(before[0].error)).toMatchObject({ code: 'EJOB_TIMEOUT' });
  } finally { await f.close(); }
}, 10_000);

it.skipIf(!databaseUrl)('a lost claim is logged immediately and a cooperative handler cannot start an effect', async () => {
  const f = await processFixture();
  try {
    const worker = await f.worker(1, 5000);
    await f.enqueue(makeJob('notify_outcome', 'req_' + 'a'.repeat(26)));
    worker.tick('notify_outcome', 'cooperative', Date.now(), true);
    await worker.receive('entered');
    await vi.waitFor(() => expect(worker.messages).toContainEqual(expect.objectContaining({
      type: 'log', message: 'job_lease_lost',
    })), { timeout: 1500 });
    await worker.receive('done');
    worker.resume();
    await worker.receive('cancelled');
    expect(await f.effects('success')).toBe(0);
  } finally { await f.close(); }
}, 10_000);

it.skipIf(!databaseUrl)('the running lane processes remaining jobs and stops cleanly with a hung handler', async () => {
  const f = await processFixture();
  try {
    const worker = await f.worker(2, 750, 150);
    await f.enqueue(makeJob('invite_signer', 'req_' + '0'.repeat(26)));
    await f.enqueue(makeJob('invite_signer', 'req_' + '1'.repeat(25) + '0'));
    await f.enqueue(makeJob('invite_signer', 'req_' + '1'.repeat(26)));
    worker.start('lane');
    await worker.receive('entered');
    await vi.waitFor(async () => expect(await f.effects('success')).toBe(1), { timeout: 2000 });
    await vi.waitFor(async () => {
      const rows = await f.rows();
      expect(rows).toHaveLength(2);
      for (const row of rows) expect(JSON.parse(row.error)).toMatchObject({ code: 'EJOB_TIMEOUT' });
    }, { timeout: 2500 });
    await f.enqueue(makeJob('invite_signer', 'req_' + '2'.repeat(25) + '0'));
    // Wait for the second hung job to be claimed, then stop before its deadline.
    await vi.waitFor(async () => expect((await f.rows()).some(row => row.lease !== null)).toBe(true), { timeout: 2500 });
    const stopped = await Promise.race([worker.stop(), delay(2000).then(() => null)]);
    expect(stopped).toEqual({ code: 0, signal: null });
    expect((await f.rows()).every(row => row.lease === null)).toBe(true);
    expect((await f.rows()).some(row => row.tries === 0 && row.error === null && !row.failed)).toBe(true);
  } finally { await f.close(); }
}, 15_000);

it.skipIf(!databaseUrl)('a finalisation timeout on its last try records the normal durable failure follow-up', async () => {
  const f = await processFixture();
  try {
    const worker = await f.worker(2, 300);
    await f.enqueue(makeJob('finalise_request', 'req_' + 'a'.repeat(26)));
    await f.admin.query('UPDATE esign.jobs SET attempt=7,tries=7');
    worker.tick('finalise_request', 'never');
    await worker.receive('entered');
    await worker.receive('done');
    const [row] = await f.rows();
    expect(row).toMatchObject({ tries: 8, failed: true, lease: null });
    expect(JSON.parse(row.error)).toMatchObject({ code: 'EJOB_TIMEOUT' });
    expect(worker.messages).toContainEqual(expect.objectContaining({
      type: 'log', message: 'job_failed', attempt: 8, code: 'EJOB_TIMEOUT',
    }));
    expect(await f.effects('failure')).toBe(1);
  } finally { await f.close(); }
}, 10_000);

it.skipIf(!databaseUrl)('elapsed time still wins if the event loop delays the deadline callback', async () => {
  const f = await processFixture();
  try {
    const worker = await f.worker(2, 150);
    await f.enqueue(makeJob('deliver_event', 'req_' + 'a'.repeat(26)));
    worker.tick('deliver_event', 'sync_late');
    await worker.receive('done');
    const [row] = await f.rows();
    expect(row).toMatchObject({ tries: 1, failed: false, lease: null });
    expect(JSON.parse(row.error)).toMatchObject({ code: 'EJOB_TIMEOUT' });
  } finally { await f.close(); }
}, 10_000);
