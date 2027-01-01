import { setTimeout as delay } from 'node:timers/promises';
import { expect, it } from 'vitest';
import { databaseUrl } from '../../store/__tests__/database.js';
import { makeJob, processFixture } from './process-fixture.js';

it.skipIf(!databaseUrl)('a hung SIGTERM handler gets the full production grace and is released before the service limit', async () => {
  const f = await processFixture();
  try {
    const worker = await f.worker(3);
    await f.enqueue(makeJob('invite_signer', 'req_' + 'a'.repeat(26)));
    worker.tick('invite_signer', 'never');
    await worker.receive('entered');
    const started = performance.now();
    const stopped = worker.terminate();
    await worker.receive('stopping');
    await delay(1000);
    expect((await f.rows())[0]).toMatchObject({ tries: 1, failed: false });
    expect((await f.rows())[0].lease).not.toBeNull();
    expect(await Promise.race([stopped, delay(27000).then(() => null)])).toEqual({ code: 0, signal: null });
    const elapsed = performance.now() - started;
    expect(elapsed).toBeGreaterThanOrEqual(19_900);
    expect(elapsed).toBeLessThan(28_000);
    expect((await f.rows())[0]).toMatchObject({ attempt: 1, tries: 0, failed: false, lease: null, error: null });
  } finally { await f.close(); }
}, 32_000);
