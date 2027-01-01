import { expect, it } from 'vitest';
import { createLogger } from '../../config/logger.js';
import { databaseUrl } from '../../store/__tests__/database.js';
import { fixture } from './fixture.js';

it.skipIf(!databaseUrl)('retains safe diagnostic details even if the worker cannot record the finalisation failure', async () => {
  const f = await fixture();
  try {
    const request = await f.create([1]);
    await f.invite();
    await f.sign(request.id, f.token(0));
    f.failSeal();
    await expect(f.finalise(request.id)).rejects.toThrow();
    const lines: string[] = [];
    createLogger(line => lines.push(line)).error('signing_job_failed', f.failures.at(-1));
    const log = JSON.parse(lines[0]!);
    expect(log).toMatchObject({ requestId: request.id, kind: 'finalise_request', errorClass: 'Error' });
    expect(log.stack).toEqual(expect.arrayContaining([expect.stringContaining('src/lifecycle/') ]));
    expect(lines[0]).not.toContain('Sealing failure');
  } finally {
    await f.db.close();
  }
});
