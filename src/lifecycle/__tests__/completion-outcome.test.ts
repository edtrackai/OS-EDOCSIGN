import { expect, it } from 'vitest';
import { JOB_ATTEMPT_LIMITS } from '../../contract/index.js';
import { endFailedCommand, retryFailed } from '../../cli/index.js';
import { realIds } from '../index.js';
import { databaseUrl } from '../../store/__tests__/database.js';
import { fixture, origin } from './fixture.js';
import { isCompletionFailed } from '../evidence-state.js';

type Fixture = Awaited<ReturnType<typeof fixture>>;

async function failCompletion(f: Fixture) {
  const request = await f.create([1]);
  await f.invite();
  const token = f.token(0);
  await f.sign(request.id, token);
  for (let attempt = 1; attempt <= JOB_ATTEMPT_LIMITS.ordinary; attempt++) {
    const [claim] = await f.db.store.system.claimJobs(1, 60, ['finalise_request']);
    if (!claim || claim.job.kind !== 'finalise_request') throw new Error('Expected a finalisation claim');
    expect(claim.tries).toBe(attempt);
    f.failSeal();
    await expect(f.service.runFinalise(claim.job)).rejects.toThrow('Sealing failure');
    const retry = attempt === JOB_ATTEMPT_LIMITS.ordinary ? null : 0;
    expect(await f.db.store.system.failClaim(claim.id, claim.attempt, 'failure', retry)).toBe(true);
    expect(await f.service.getRequest(f.caller, request.id)).toMatchObject({
      status: 'completing', problem: retry === null ? 'completion_failed' : null,
    });
  }
  expect(await f.db.store.system.claimJobs(1, 60, ['finalise_request'])).toEqual([]);
  return { request, token };
}

it.skipIf(!databaseUrl)('reports failed completion throughout exhaustion, then successful operator retry clears it', async () => {
  const f = await fixture();
  try {
    const { request, token } = await failCompletion(f);
    expect(await f.service.signingOutcome(request.id, token)).toMatchObject({ requestStatus: 'completing', completionFailed: true, endedAt: null });
    expect((await f.service.getRequest(f.caller, request.id)).problem).toBe('completion_failed');
    await retryFailed(f.db.store.system, () => {});
    expect(await f.service.signingOutcome(request.id, token)).toMatchObject({completionFailed:true});
    const [claim] = await f.db.store.system.claimJobs(1, 60, ['finalise_request']);
    if (!claim || claim.job.kind !== 'finalise_request') throw new Error('Expected the retried finalisation');
    await f.service.runFinalise(claim.job);
    expect(await f.db.store.system.completeClaim(claim.id, claim.attempt)).toBe(true);
    expect(await f.service.getRequest(f.caller, request.id)).toMatchObject({ status: 'completed', problem: null });
    expect(await f.service.signingOutcome(request.id, token)).toMatchObject({ requestStatus: 'completed', completionFailed: false, endedAt: expect.any(String) });
  } finally { await f.db.close(); }
});

it.skipIf(!databaseUrl)('reports an operator-ended failed completion consistently in the outcome and email', async () => {
  const f = await fixture();
  try {
    const { request, token } = await failCompletion(f);
    await endFailedCommand(['end-failed', f.caller.accountId, request.id, 'Cannot produce the PDF'], f.db.store,
      { now: () => new Date() }, realIds, () => {});
    expect(await f.service.getRequest(f.caller, request.id)).toMatchObject({ status: 'voided', problem: null });
    const [claim] = await f.db.store.system.claimJobs(1, 60, ['notify_outcome']);
    if (!claim || claim.job.kind !== 'notify_outcome') throw new Error('Expected an outcome notice');
    await f.service.runNotifyOutcome(claim.job);
    expect(f.messages.at(-1)?.text).toContain('We could not produce a signed PDF');
    expect(f.messages.at(-1)?.subject).toBe('There is no signed copy of “Agreement <&>”');
    expect(await f.service.signingOutcome(request.id, token)).toMatchObject({ requestStatus: 'voided', completionFailed: true, endedAt: expect.any(String) });
  } finally { await f.db.close(); }
});

it.skipIf(!databaseUrl).each(['in_progress', 'completing', 'completed', 'declined', 'expired', 'voided'] as const)(
  'reports false for ordinary %s outcomes', async status => {
    const f = await fixture();
    try {
      const request = await f.create([1]);
      await f.invite();
      const token = f.token(0);
      if (status === 'completing' || status === 'completed') await f.sign(request.id, token);
      if (status === 'completed') await f.finalise(request.id);
      if (status === 'declined') await f.service.decline(request.id, token, { reason: 'Declined' }, origin);
      if (status === 'expired') f.advance(91 * 86400000);
      if (status === 'voided') await f.service.voidRequest(f.caller, request.id, 'Cancelled', origin);
      expect(await f.service.signingOutcome(request.id, token)).toMatchObject({ requestStatus: status, completionFailed: false });
    } finally { await f.db.close(); }
  });

it.skipIf(!databaseUrl)('a draft has no completion failure and no exposed signing outcome', async () => {
  const f = await fixture();
  try {
    const request = await f.create([1], false);
    const stored = await f.service.getRequest(f.caller, request.id);
    expect(stored.status).toBe('draft');
    expect(isCompletionFailed(stored)).toBe(false);
    await expect(f.service.signingOutcome(request.id, 'unused')).rejects.toMatchObject({ code: 'link_invalid' });
  } finally { await f.db.close(); }
});
