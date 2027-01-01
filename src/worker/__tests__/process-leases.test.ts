import { setTimeout as delay } from 'node:timers/promises';
import { expect, it, vi } from 'vitest';
import { databaseUrl } from '../../store/__tests__/database.js';
import { makeJob, processFixture } from './process-fixture.js';

it.skipIf(!databaseUrl)('a healthy long job renews its lease while another process tries to claim it', async () => {
  const f = await processFixture();
  try {
    const first = await f.worker(1);
    const second = await f.worker();
    await f.enqueue(makeJob('invite_signer', 'req_' + 'a'.repeat(26)));
    first.tick('invite_signer', 'before', 0);
    await first.receive('entered');
    const initial = (await f.rows())[0].lease;
    await delay(1200);
    expect((await f.rows())[0].lease.getTime()).toBeGreaterThan(initial.getTime());
    second.tick('invite_signer', 'success', Date.UTC(2099, 0, 1));
    expect(await second.receive('done')).toMatchObject({ claimed: false });
    first.resume();
    expect(await first.receive('done')).toMatchObject({ claimed: true });
    expect(await f.rows()).toHaveLength(0);
    expect(await f.effects('success')).toBe(1);
  } finally { await f.close(); }
}, 15_000);

it.skipIf(!databaseUrl)('a live stale worker cannot erase the new worker’s failure or retry', async () => {
  const f = await processFixture();
  try {
    const first = await f.worker(1);
    const second = await f.worker();
    await f.enqueue(makeJob('notify_outcome', 'req_' + 'a'.repeat(26)));
    first.tick('notify_outcome', 'before', Date.UTC(2099, 0, 1), true);
    await first.receive('entered');
    await vi.waitFor(async () => {
      expect((await f.admin.query('SELECT lease<=clock_timestamp() AS expired FROM esign.jobs')).rows[0].expired).toBe(true);
    }, { timeout: 3000 });
    second.tick('notify_outcome', 'before_fail', 0);
    await second.receive('entered');
    first.resume();
    await first.receive('done');
    expect(first.messages).toContainEqual(expect.objectContaining({ type: 'log', message: 'job_lease_lost' }));
    expect((await f.rows())[0]).toMatchObject({ attempt: 2, failed: false });
    second.resume();
    await second.receive('done');
    const row = (await f.rows())[0];
    expect(row).toMatchObject({ attempt: 2, failed: false, lease: null });
    expect(second.messages).toContainEqual(expect.objectContaining({ type: 'log', message: 'job_retry' }));
    second.tick('notify_outcome', 'success', Date.UTC(2099, 0, 1));
    expect(await second.receive('done')).toMatchObject({ claimed: false });
    await f.admin.query("UPDATE esign.jobs SET due=clock_timestamp()-interval '1 second'");
    second.tick('notify_outcome', 'success', 0);
    await second.receive('done');
    expect(await f.rows()).toHaveLength(0);
    expect(await f.effects('success')).toBe(1);
  } finally { await f.close(); }
}, 15_000);

it.skipIf(!databaseUrl)('database time controls future jobs, retry delays and operator requeue despite application clock jumps', async () => {
  const f = await processFixture();
  try {
    const one = await f.worker();
    const two = await f.worker();
    const job = makeJob('finalise_request', 'req_' + 'a'.repeat(26));
    const future = (await f.admin.query("SELECT clock_timestamp()+interval '1 hour' AS due")).rows[0].due;
    await f.enqueue(job, future.toISOString());
    one.tick(job.kind, 'success', Date.UTC(2099, 0, 1));
    expect(await one.receive('done')).toMatchObject({ claimed: false });
    await f.admin.query("UPDATE esign.jobs SET due=clock_timestamp()-interval '1 second'");
    two.tick(job.kind, 'fail', 0);
    await two.receive('done');
    const remaining = Number((await f.admin.query('SELECT extract(epoch FROM due-clock_timestamp()) AS remaining FROM esign.jobs')).rows[0].remaining);
    expect(remaining).toBeGreaterThan(25);
    expect(remaining).toBeLessThanOrEqual(30);
    one.tick(job.kind, 'success', Date.UTC(2099, 0, 1));
    expect(await one.receive('done')).toMatchObject({ claimed: false });
    await f.admin.query("UPDATE esign.jobs SET due=clock_timestamp()-interval '1 second',attempt=7,tries=7");
    one.tick(job.kind, 'fail', Date.UTC(2099, 0, 1));
    await one.receive('done');
    expect(one.messages).toContainEqual(expect.objectContaining({ type: 'log', message: 'job_failed', attempt: 8 }));
    expect(await f.effects('failure')).toBe(1);
    expect((await f.rows())[0]).toMatchObject({ attempt: 8, tries: 8, failed: true });
    expect(await f.db.store.system.retryFailedJobs()).toBe(1);
    two.tick(job.kind, 'success', 0);
    expect(await two.receive('done')).toMatchObject({ claimed: true });
    expect(await f.rows()).toHaveLength(0);
  } finally { await f.close(); }
}, 15_000);
