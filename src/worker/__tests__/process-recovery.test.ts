import { randomInt } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, it } from 'vitest';
import { databaseUrl } from '../../store/__tests__/database.js';
import { kinds, makeJob, processFixture } from './process-fixture.js';

it.skipIf(!databaseUrl)('recovers each job kind after a process is killed before or after its durable effect', async () => {
  const f = await processFixture();
  try {
    const survivor = await f.worker();
    for (const [index, kind] of kinds.entries()) {
      const victim = await f.worker();
      await f.enqueue(makeJob(kind, 'req_' + String(index).padStart(26, '0')));
      const after = randomInt(2) === 1;
      victim.tick(kind, after ? 'after' : 'before');
      await victim.receive(after ? 'effect' : 'entered');
      await delay(randomInt(5, 25));
      await victim.kill();
      await f.expire();
      survivor.tick(kind, 'success', index % 2 ? 0 : Date.UTC(2099, 0, 1));
      expect(await survivor.receive('done')).toMatchObject({ claimed: true });
      expect(await f.rows()).toHaveLength(0);
      expect(await f.effects('success')).toBe(index + 1);
    }
  } finally { await f.close(); }
}, 25_000);
