import { setTimeout as delay } from 'node:timers/promises';
import { JOB_ATTEMPT_LIMITS, JOB_MAX_RUNTIME_SECONDS, type AccountService, type BatchService, type ClaimedJob, type Clock, type Job, type Logger, type SigningService, type Store } from '../contract/index.js';
import { describeError } from '../config/logger.js';

type JobHandler<K extends Job['kind']> = (job: Extract<Job, { kind: K }>, signal: AbortSignal, tries?: number) => Promise<void>;

export interface WorkerDependencies {
  system: Pick<Store['system'], 'claimJobs' | 'extendClaim' | 'completeClaim' | 'failClaim' | 'releaseClaim' | 'cleanUp'> & Partial<Pick<Store['system'], 'beginService'>>;
  signing: Pick<SigningService, 'expireDue' | 'remindDue'> & {
    runInviteSigner: JobHandler<'invite_signer'>;
    runRemindSigner: JobHandler<'remind_signer'>;
    runNotifyOutcome: JobHandler<'notify_outcome'>;
    runFinalise: JobHandler<'finalise_request' | 'finalise_with_answers'>;
  };
  /** Left out where no batches can be there, as in tests of other work. */
  batches?: Pick<BatchService, 'wakeIdle'> & { runRow: JobHandler<'send_batch_row'> };
  accounts?: Pick<AccountService, 'work'>;
  webhooks: {
    runFanOut: JobHandler<'fan_out_event'>;
    runDelivery: JobHandler<'deliver_event'>;
  };
  clock: Clock;
  logger: Logger;
  retryDelaySeconds: (attempt: number) => number | null;
  leaseSeconds?: number;
  /** Allows shorter deadlines in tests only. Production ceilings cannot be increased. */
  jobTimeoutMs?: number;
  /** Allows a shorter shutdown grace in tests. */
  shutdownGraceMs?: number;
}

const mailKinds = ['invite_signer', 'notify_outcome'] as const;
/** Kept out of the way of invitations, which somebody is waiting for. */
const reminderKinds = ['remind_signer'] as const;
const processingKinds = ['finalise_request', 'finalise_with_answers', 'fan_out_event'] as const;
const ordinaryKinds = [...mailKinds,...reminderKinds,...processingKinds] as const;
/** A batch never keeps anything else waiting. There is at most one of these for each batch. */
const batchKinds = ['send_batch_row'] as const;
const deliveryKinds = ['deliver_event'] as const;
const SHUTDOWN_GRACE_MS = 20_000;

export function createWorker(deps: WorkerDependencies) {
  const { system, signing, webhooks, clock, logger } = deps;
  const controller = new AbortController();
  const stopRunning = new AbortController();
  let stopping: Promise<void> | undefined;
  let shutdownDeadline: number | undefined;
  let running: Promise<void> | undefined;
  const activeTicks = new Set<Promise<boolean>>();
  const activeOperations = new Set<Record<string,unknown>>();
  const leaseSeconds = deps.leaseSeconds ?? 600;
  if (!Number.isInteger(leaseSeconds) || leaseSeconds < 1) throw new Error('Invalid job lease duration');
  if (deps.jobTimeoutMs !== undefined && (!Number.isSafeInteger(deps.jobTimeoutMs) || deps.jobTimeoutMs < 1)) throw new Error('Invalid job timeout');
  if (deps.shutdownGraceMs !== undefined && (!Number.isSafeInteger(deps.shutdownGraceMs) || deps.shutdownGraceMs < 1)) throw new Error('Invalid shutdown grace');
  const shutdownGraceMs = Math.min(SHUTDOWN_GRACE_MS, deps.shutdownGraceMs ?? Infinity);
  const heartbeatMs = Math.max(100, Math.floor(leaseSeconds * 1000 / 3));

  async function dispatch({ job, tries }: ClaimedJob, signal: AbortSignal) {
    signal.throwIfAborted();
    switch (job.kind) {
      case 'invite_signer': return signing.runInviteSigner(job, signal, tries);
      case 'remind_signer': return signing.runRemindSigner(job, signal);
      case 'notify_outcome': return signing.runNotifyOutcome(job, signal, tries);
      case 'finalise_request':
      case 'finalise_with_answers': return signing.runFinalise(job, signal);
      case 'send_batch_row':
        if (!deps.batches) throw new Error('No batches here');
        return deps.batches.runRow(job, signal, tries);
      case 'fan_out_event': return webhooks.runFanOut(job, signal);
      case 'deliver_event': return webhooks.runDelivery(job, signal);
    }
  }

  function jobFields(claimed: ClaimedJob) {
    const { job } = claimed, about = 'event' in job ? job.event.data : job;
    return {
      kind: job.kind, attempt: claimed.tries, jobId: claimed.id,
      ...('batchId' in about ? { batchId: about.batchId } : { requestId: about.requestId }),
    };
  }

  async function finishFailure(claimed: ClaimedJob, error: unknown, seconds: number | null) {
    // failClaim records the job and any finalisation failure follow-up atomically.
    const recorded = await system.failClaim(claimed.id, claimed.attempt, JSON.stringify(describeError(error)), seconds);
    if (recorded) {
      const cause = error instanceof Error ? error.cause as NodeJS.ErrnoException | undefined : undefined;
      const fields = { ...jobFields(claimed), error };
      if (cause?.code === '53100' || cause?.code === '53200' || cause?.code === '53400') logger.error(seconds === null ? 'job_failed' : 'job_retry', fields);
      else logger.warn(seconds === null ? 'job_failed' : 'job_retry', fields);
    }
    return recorded;
  }

  function retryDelay(claimed: ClaimedJob): number | null {
    if (claimed.job.kind === 'deliver_event') {
      return claimed.tries >= JOB_ATTEMPT_LIMITS.delivery ? null : deps.retryDelaySeconds(claimed.tries);
    }
    return claimed.tries >= JOB_ATTEMPT_LIMITS.ordinary ? null : Math.min(3600, 30 * 2 ** (claimed.tries - 1));
  }

  type Outcome = { success: true } | { success: false; error: unknown };

  async function release(claimed: ClaimedJob) {
    if (await system.releaseClaim(claimed.id, claimed.attempt, !claimed.exhausted)) {
      logger.info('job_released', jobFields(claimed));
    } else {
      logger.warn('job_lease_lost', jobFields(claimed));
    }
  }

  async function processJob(claimed: ClaimedJob) {
    const fields = jobFields(claimed);
    if (claimed.exhausted) {
      const error = Object.assign(new Error('The last job attempt ended without a result.'), { code: 'EJOB_LEASE_EXPIRED' });
      if (!await finishFailure(claimed, error, null)) logger.warn('job_lease_lost', fields);
      return;
    }

    const execution = new AbortController();
    const signal = execution.signal;
    let lost = false;
    let returning = false;
    const cancelled = new Promise<Outcome>(resolve => {
      signal.addEventListener('abort', () => resolve({ success: false, error: signal.reason }), { once: true });
    });
    const timeoutMs = Math.min(JOB_MAX_RUNTIME_SECONDS[claimed.job.kind] * 1000, deps.jobTimeoutMs ?? Infinity);
    const deadlineAt = performance.now() + timeoutMs;
    const timeoutError = Object.assign(new Error('Job execution exceeded its time limit.'), { code: 'EJOB_TIMEOUT' });
    const shutdown = () => {
      if (signal.aborted) return;
      if (shutdownDeadline !== undefined && deadlineAt < shutdownDeadline && performance.now() >= deadlineAt) {
        execution.abort(timeoutError);
        return;
      }
      returning = true;
      execution.abort(new Error('Worker shutdown grace expired.'));
    };
    const expire = () => {
      if (shutdownDeadline !== undefined && shutdownDeadline <= deadlineAt && performance.now() >= shutdownDeadline) shutdown();
      else execution.abort(timeoutError);
    };
    const timer = setTimeout(expire, timeoutMs);
    stopRunning.signal.addEventListener('abort', shutdown, { once: true });
    if (stopRunning.signal.aborted) shutdown();

    // A renewal already in flight may finish after cancellation; its fenced update
    // cannot affect a recorded result or a newer attempt. Never wait on it to free a lane.
    void (async () => {
      while (!signal.aborted) {
        await delay(heartbeatMs, undefined, { signal }).catch(() => {});
        if (signal.aborted) return;
        const now = performance.now();
        if (shutdownDeadline !== undefined && now >= shutdownDeadline && shutdownDeadline <= deadlineAt) { shutdown(); return; }
        if (now >= deadlineAt) { expire(); return; }
        try {
          const owned = await system.extendClaim(claimed.id, claimed.attempt, leaseSeconds);
          if (!owned && !signal.aborted) {
            lost = true;
            logger.warn('job_lease_lost', fields);
            execution.abort(new Error('Job lease lost.'));
          }
        } catch (error) {
          if (!signal.aborted) logger.warn('job_lease_renewal_failed', { ...fields, error });
        }
      }
    })();

    let outcome: Outcome;
    try {
      // Only this race's outcome may acknowledge the claim. A detached handler's
      // eventual rejection is observed, but its result cannot acknowledge the job.
      const handled = dispatch(claimed, signal).then<Outcome, Outcome>(
        () => ({ success: true }),
        error => ({ success: false, error }),
      );
      outcome = await Promise.race([cancelled, handled]);
      // Promise continuations can run ahead of an overdue timer after a blocked event loop.
      if (!signal.aborted) {
        const now = performance.now();
        if (shutdownDeadline !== undefined && now >= shutdownDeadline && shutdownDeadline <= deadlineAt) {
          shutdown();
          outcome = { success: false, error: signal.reason };
        } else if (now >= deadlineAt) {
          expire();
          outcome = { success: false, error: timeoutError };
        }
      }
    } finally {
      clearTimeout(timer);
      stopRunning.signal.removeEventListener('abort', shutdown);
      execution.abort();
    }

    if (lost) return;
    if (returning) { await release(claimed); return; }
    const recorded = outcome.success
      ? await system.completeClaim(claimed.id, claimed.attempt)
      : await finishFailure(claimed, outcome.error, retryDelay(claimed));
    if (!recorded) logger.warn('job_lease_lost', fields);
  }

  async function claimAndProcess(kinds: readonly Job['kind'][],operation:Record<string,unknown>): Promise<boolean> {
    const [claimed] = await system.claimJobs(1, leaseSeconds, kinds);
    if (!claimed) return false;
    Object.assign(operation,jobFields(claimed));
    try {
      // A claim request already in flight when admission stopped must not dispatch.
      if (controller.signal.aborted) await release(claimed);
      else await processJob(claimed);
    }
    catch (error) { logger.error('job_result_failed', { ...jobFields(claimed), error }); }
    return true;
  }

  function tick(kinds: readonly Job['kind'][] = ordinaryKinds): Promise<boolean> {
    if (controller.signal.aborted) return Promise.resolve(false);
    const operation={kind:'claim_jobs'};
    activeOperations.add(operation);
    const work = claimAndProcess(kinds,operation);
    activeTicks.add(work);
    const done=()=>{activeTicks.delete(work);activeOperations.delete(operation);};
    void work.then(done,done);
    return work;
  }

  async function sleep(ms: number) {
    await delay(ms, undefined, { signal: controller.signal }).catch(() => {});
  }

  async function lane(kinds: readonly Job['kind'][]) {
    while (!controller.signal.aborted) {
      try { if (await tick(kinds)) continue; }
      catch (error) { logger.error('job_claim_failed', { error }); }
      await sleep(1000);
    }
  }

  async function expiry() {
    while (!controller.signal.aborted) {
      const operation={kind:'expire_due'};activeOperations.add(operation);
      try { await signing.expireDue(100); }
      catch (error) { logger.error('expiry_failed', { error }); }
      finally {activeOperations.delete(operation);}
      if (controller.signal.aborted) return;
      const reminding={kind:'remind_due'};activeOperations.add(reminding);
      try { await signing.remindDue(100); }
      catch (error) { logger.error('reminders_failed', { error }); }
      finally {activeOperations.delete(reminding);}
      if (controller.signal.aborted) return;
      const waking={kind:'wake_batches'};activeOperations.add(waking);
      try { await deps.batches?.wakeIdle(100); }
      catch (error) { logger.error('batches_failed', { error }); }
      finally {activeOperations.delete(waking);}
      await sleep(30_000);
    }
  }

  /** Cancels and erases what closed accounts leave. In a loop of its own, so that nobody else waits for it. */
  async function accounts() {
    while (!controller.signal.aborted) {
      const operation={kind:'accounts'};activeOperations.add(operation);
      let more = false;
      try { more = await deps.accounts!.work(controller.signal); }
      catch (error) { logger.error('account_work_failed', { error }); }
      finally {activeOperations.delete(operation);}
      if (!more) await sleep(10_000);
    }
  }

  /** Another instance that was started without sending may have written down that nothing goes out. That is not true while this one works. */
  async function saySending() {
    while (!controller.signal.aborted) {
      const operation={kind:'say_sending'};activeOperations.add(operation);
      try { await system.beginService!(false); }
      catch (error) { logger.warn('sending_not_saved', { error }); }
      finally {activeOperations.delete(operation);}
      await sleep(10_000);
    }
  }

  async function cleanUp() {
    while (!controller.signal.aborted) {
      const operation={kind:'clean_up'};activeOperations.add(operation);
      try { await system.cleanUp(clock.now().toISOString()); }
      catch (error) { logger.error('cleanup_failed', { error }); }
      finally {activeOperations.delete(operation);}
      await sleep(3_600_000);
    }
  }

  return {
    tick,
    pending:()=>[...activeOperations],
    start() {
      running ??= Promise.all([
        ...Array.from({ length: 2 }, () => lane(mailKinds)),
        // Two, so that one customer with many reminders does not go before everybody else: who has the fewest in work comes next.
        ...Array.from({ length: 2 }, () => lane(reminderKinds)),
        ...Array.from({ length: 2 }, () => lane(processingKinds)),
        ...(deps.batches ? Array.from({ length: 2 }, () => lane(batchKinds)) : []),
        // An outside signer that does not answer can keep both of those waiting. Webhooks go on.
        lane(['fan_out_event']),
        ...Array.from({ length: 4 }, () => lane(deliveryKinds)),
        expiry(),
        ...(deps.accounts ? [accounts()] : []),
        ...(system.beginService ? [saySending()] : []),
        cleanUp(),
      ]).then(() => {});
    },
    stop() {
      if (!stopping) {
        shutdownDeadline = performance.now() + shutdownGraceMs;
        controller.abort();
        stopping = (async () => {
          const timer = setTimeout(() => stopRunning.abort(), shutdownGraceMs);
          try {
            await Promise.allSettled([running, ...activeTicks]);
          } finally {
            clearTimeout(timer);
            stopRunning.abort();
          }
        })();
      }
      return stopping;
    },
  };
}
