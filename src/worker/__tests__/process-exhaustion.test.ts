import { randomInt } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, it } from 'vitest';
import { JOB_ATTEMPT_LIMITS } from '../../contract/index.js';
import { databaseUrl } from '../../store/__tests__/database.js';
import { kinds, makeJob, processFixture } from './process-fixture.js';

it.skipIf(!databaseUrl).each(kinds)('caps crash attempts for %s and records a terminal result', async kind => {
  const f = await processFixture();
  try {
    const survivor = await f.worker();
    await f.enqueue(makeJob(kind, 'req_' + 'a'.repeat(26)));
    const limit = kind === 'deliver_event' ? JOB_ATTEMPT_LIMITS.delivery : JOB_ATTEMPT_LIMITS.ordinary;
    for (let attempt = 1; attempt <= limit; attempt++) {
      const victim = await f.worker();
      victim.tick(kind, 'before');
      await victim.receive('entered');
      await delay(randomInt(3, 20));
      await victim.kill();
      expect((await f.rows())[0]).toMatchObject({ attempt, tries: attempt, failed: false });
      await f.expire();
    }
    survivor.tick(kind);
    expect(await survivor.receive('done')).toMatchObject({ claimed: true });
    expect(survivor.messages).not.toContainEqual(expect.objectContaining({ type: 'entered' }));
    expect(survivor.messages).toContainEqual(expect.objectContaining({
      type: 'log', message: 'job_failed', attempt: limit, code: 'EJOB_LEASE_EXPIRED',
    }));
    const row = (await f.rows())[0];
    expect(row).toMatchObject({ attempt: limit + 1, tries: limit, failed: true, lease: null });
    expect(JSON.parse(row.error)).toMatchObject({ code: 'EJOB_LEASE_EXPIRED' });
    expect(await f.effects('success')).toBe(0);
    expect(await f.effects('failure')).toBe(kind.startsWith('finalise_') ? 1 : 0);
    survivor.tick(kind);
    expect(await survivor.receive('done')).toMatchObject({ claimed: false });
  } finally { await f.close(); }
}, 25_000);

it.skipIf(!databaseUrl)('a kill after terminal finalisation failure commits cannot duplicate its transactional follow-up', async () => {
  const f = await processFixture();
  try {
    const survivor = await f.worker();
    const victim = await f.worker();
    await f.enqueue(makeJob('finalise_request', 'req_' + 'b'.repeat(26)));
    await f.admin.query("UPDATE esign.jobs SET attempt=8,tries=8,lease=clock_timestamp()-interval '1 second'");
    victim.tick('finalise_request', 'after_followup');
    await victim.receive('followup_effect');
    await victim.kill();
    expect((await f.rows())[0]).toMatchObject({ failed: true, tries: 8, lease: null });
    expect(await f.effects('failure')).toBe(1);
    survivor.tick('finalise_request');
    expect(await survivor.receive('done')).toMatchObject({ claimed: false });
    expect(await f.effects('failure')).toBe(1);
  } finally { await f.close(); }
}, 15_000);
