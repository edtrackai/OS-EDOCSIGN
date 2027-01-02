import { expect, it, vi } from 'vitest';
import type { ClaimedJob } from '../../contract/index.js';
import { createWorker } from '../index.js';

it.each([false, true])('returns a claim arriving during shutdown without dispatch (exhausted=%s)', async exhausted => {
  let finishClaim!: (claimed: ClaimedJob[]) => void;
  const claim = new Promise<ClaimedJob[]>(resolve => { finishClaim = resolve; });
  const runFinalise = vi.fn(async () => {});
  const system = {
    claimJobs: vi.fn(() => claim),
    completeClaim: vi.fn(async () => true),
    failClaim: vi.fn(async () => true),
    extendClaim: vi.fn(async () => true),
    releaseClaim: vi.fn(async () => true),
    cleanUp: vi.fn(async () => {}),
  };
  const worker = createWorker({
    system,
    signing: { runInviteSigner: async () => {}, runNotifyOutcome: async () => {}, runFinalise, runRemindSigner: async () => {}, expireDue: async () => 0, remindDue: async () => 0 },
    webhooks: { runFanOut: async () => {}, runDelivery: async () => {} },
    clock: { now: () => new Date() },
    logger: { info() {}, warn() {}, error() {} },
    retryDelaySeconds: () => null,
    shutdownGraceMs: 100,
  });
  const pending = worker.tick();
  expect(worker.pending()).toEqual([{kind:'claim_jobs'}]);
  const stopped = worker.stop();
  expect(await worker.tick()).toBe(false);
  finishClaim([{ id: 'job', attempt: 9, tries: 8, exhausted, job: { kind: 'finalise_request', accountId: 'a', requestId: 'r' } }]);
  expect(await pending).toBe(true);
  await stopped;
  expect(worker.pending()).toEqual([]);
  expect(system.claimJobs).toHaveBeenCalledOnce();
  expect(system.releaseClaim).toHaveBeenCalledExactlyOnceWith('job', 9, !exhausted);
  expect(runFinalise).not.toHaveBeenCalled();
  expect(system.failClaim).not.toHaveBeenCalled();
  expect(system.completeClaim).not.toHaveBeenCalled();
});
