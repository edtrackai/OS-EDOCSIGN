import { expect, it, vi } from 'vitest';
import { EsignError, type ClaimedJob, type Job } from '../contract/index.js';
import { createLogger } from '../config/logger.js';
import { createWorker } from '../worker/index.js';

function fixture() {
  const claimed: ClaimedJob = { id: 'job', attempt: 1, tries: 1, exhausted: false, job: { kind: 'invite_signer', accountId: 'account', requestId: 'request', signerId: 'signer', linkGeneration: 1 } };
  const queue = [claimed];
  const system = {
    claimJobs: vi.fn(async (limit: number, _lease: number, kinds?: readonly Job['kind'][]) => {
      const matching = queue.filter(item => !kinds || kinds.includes(item.job.kind)).slice(0, limit);
      for (const item of matching) queue.splice(queue.indexOf(item), 1);
      return matching;
    }),
    cleanUp: vi.fn(async (_now: string) => {}),
    extendClaim: vi.fn(async () => true),
    completeClaim: vi.fn(async () => true),
    releaseClaim: vi.fn(async () => true),
    failClaim: vi.fn(async (_id: string, _attempt:number, _error: string, _retry: number | null) => true),
  };
  const signing = {
    runInviteSigner: vi.fn(async () => {}), runNotifyOutcome: vi.fn(async () => {}),
    runFinalise: vi.fn(async () => {}), expireDue: vi.fn(async () => 0), remindDue: vi.fn(async () => 0), runRemindSigner: vi.fn(async () => {}),
  };
  const deps = { system, signing, webhooks: { runFanOut: vi.fn(async () => {}), runDelivery: vi.fn(async () => {}) },
    clock: { now: () => new Date(0) }, logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() }, retryDelaySeconds: () => null };
  return { claimed, deps, system, signing, queue };
}
it('claims one job per lease and completes it once across two workers', async () => {
  const { deps, signing, system } = fixture();
  await Promise.all([createWorker(deps).tick(), createWorker(deps).tick()]);
  expect(signing.runInviteSigner).toHaveBeenCalledTimes(1);
  expect(system.completeClaim).toHaveBeenCalledExactlyOnceWith('job',1);
  expect(signing.expireDue).not.toHaveBeenCalled();
});
it('records retry and permanent failure with fixed messages', async () => {
  for (const attempt of [1, 8]) {
    const { deps, claimed, signing, system } = fixture();
    claimed.attempt = attempt;
    claimed.tries = attempt;
    signing.runInviteSigner.mockRejectedValueOnce(new Error('private details'));
    await createWorker(deps).tick();
    expect(system.failClaim).toHaveBeenCalledExactlyOnceWith('job',attempt, expect.stringContaining('"errorClass":"Error"'), attempt === 1 ? 30 : null);
    expect(system.failClaim.mock.calls[0]?.[2]).not.toContain('private details');
    expect(system.completeClaim).not.toHaveBeenCalled();
  }
});

it('keeps ordinary work moving while delivery and expiry are blocked, even when a result cannot be recorded', async () => {
  const { deps, claimed, system, signing, queue } = fixture();
  const delivery: ClaimedJob = { id: 'delivery', attempt: 1, tries: 1, exhausted: false, job: {
    kind: 'deliver_event', accountId: 'account', deliveryId: 'delivery', endpointId: 'endpoint',
    event: { id: 'event', type: 'request.sent', occurredAt: new Date(0).toISOString(),
      data: { requestId: 'request', status: 'in_progress', signerId: null, metadata: {} } },
  } };
  queue.push(delivery, { ...claimed, id: 'second' }, { ...claimed, id: 'third' }, { ...claimed, id: 'fourth' });
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  deps.webhooks.runDelivery.mockImplementation(() => blocked);
  signing.expireDue.mockRejectedValueOnce(new Error('expiry failed'));
  system.cleanUp.mockRejectedValueOnce(new Error('cleanup failed'));
  system.completeClaim.mockRejectedValueOnce(new Error('result failed'));
  const worker = createWorker(deps);
  worker.start();
  try {
    await vi.waitFor(() => {
      expect(signing.runInviteSigner).toHaveBeenCalledTimes(4);
      expect(deps.webhooks.runDelivery).toHaveBeenCalledTimes(1);
      expect(deps.logger.error).toHaveBeenCalledWith('expiry_failed', expect.anything());
      expect(deps.logger.error).toHaveBeenCalledWith('cleanup_failed', expect.anything());
      expect(system.cleanUp).toHaveBeenCalledExactlyOnceWith(new Date(0).toISOString());
      expect(deps.logger.error).toHaveBeenCalledWith('job_result_failed', expect.anything());
      expect(system.completeClaim).toHaveBeenCalledTimes(4);
    }, { timeout: 500 });
  } finally { release(); await worker.stop(); }
  expect(system.completeClaim).toHaveBeenCalledWith('delivery',1);
});

it('reports the kind, request ID and error code of a failed job through the real logger', async () => {
  const { claimed, deps, signing } = fixture();
  if (claimed.job.kind !== 'invite_signer') throw new Error('Expected invitation');
  const requestId = 'req_' + 'a'.repeat(26);
  claimed.job.requestId = requestId;
  claimed.attempt = 8;
  claimed.tries = 8;
  signing.runInviteSigner.mockRejectedValueOnce(new EsignError('unavailable'));
  const lines: string[] = [];
  await createWorker({ ...deps, logger: createLogger(line => lines.push(line)) }).tick();
  expect(lines.map(line => JSON.parse(line))).toContainEqual(expect.objectContaining({
    message: 'job_failed', kind: 'invite_signer', requestId, code: 'unavailable',
  }));
});

it('logs disk exhaustion as an error and preserves the database cause in job diagnostics', async () => {
  const { deps, signing, system } = fixture();
  const cause = Object.assign(new Error('Private database details'), { code: '53100' });
  signing.runInviteSigner.mockRejectedValueOnce(new EsignError('unavailable', { cause }));
  const lines: string[] = [];
  await createWorker({ ...deps, logger: createLogger(line => lines.push(line)) }).tick();
  expect(lines.map(line => JSON.parse(line))).toContainEqual(expect.objectContaining({
    level: 'error', message: 'job_retry', code: 'unavailable', cause: { errorClass: 'Error', code: '53100' },
  }));
  expect(JSON.parse(system.failClaim.mock.calls[0]![2])).toMatchObject({ code: 'unavailable', cause: { code: '53100' } });
  expect(lines.join('\n')).not.toContain('Private database details');
});
