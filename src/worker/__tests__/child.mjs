import { registerHooks } from 'node:module';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

// Node 22 strips the project's type syntax; its source imports use emitted .js paths.
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('.') && specifier.endsWith('.js') && context.parentURL) {
      const candidate = new URL(specifier.slice(0, -3) + '.ts', context.parentURL);
      if (existsSync(fileURLToPath(candidate))) return next(candidate.href, context);
    }
    return next(specifier, context);
  },
});

const { createWorker } = await import('../index.ts');
const { createPostgresStore } = await import('../../store/index.ts');
const { retryDelaySeconds } = await import('../../webhooks/index.ts');
const { createMailer } = await import('../../mail/index.ts');
const store = await createPostgresStore(process.env.WORKER_TEST_DB);
const send = message => { if (process.connected) process.send(message); };
let mode = 'success';
let now = Date.now();
let release;
let suppressRenewal = false;

async function hold() {
  await new Promise(resolve => { release = resolve; });
  release = undefined;
}

function marker(job, phase) {
  const requestId = job.requestId ?? job.event.data.requestId;
  return 'worker-test:' + phase + ':' + job.kind + ':' + requestId;
}

async function effect(job, phase) {
  await store.forAccount(job.accountId, async tx => {
    const key = marker(job, phase);
    if (await tx.beginIdempotent(key, key, new Date().toISOString())) return;
    await tx.finishIdempotent(key, { status: 200, body: null });
  });
}

async function run(job, signal) {
  const requestId = job.requestId ?? job.event.data.requestId;
  const executionMode = mode === 'lane' ? (requestId.endsWith('0') ? 'never' : 'success') : mode;
  send({ type: 'entered', kind: job.kind, requestId });
  if (executionMode === 'never') await new Promise(() => {});
  if (executionMode === 'slow') await delay(1500, undefined, { signal });
  if (executionMode === 'smtp') {
    const mailer = createMailer({ host: '127.0.0.1', port: Number(process.env.WORKER_TEST_SMTP_PORT), from: 'sender@example.com', user: undefined, pass: undefined });
    await mailer.send({ messageId: requestId, to: { name: 'Signer', email: 'signer@example.com' }, subject: 'Test', text: 'Test', html: '<p>Test</p>' });
  }
  if (executionMode === 'sync_late') {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 350);
    return;
  }
  if (executionMode === 'late' || executionMode === 'cooperative') {
    await hold();
    if (executionMode === 'cooperative') {
      if (signal?.aborted) { send({ type: 'cancelled' }); return; }
      await effect(job, 'success');
    }
    send({ type: 'late_return' });
    return;
  }
  if (mode === 'before' || mode === 'before_fail') await hold();
  if (mode === 'fail' || mode === 'before_fail') throw new Error('Test handler failed');
  await effect(job, 'success');
  send({ type: 'effect', kind: job.kind });
  if (mode === 'after') await hold();
}

const worker = createWorker({
  system: {
    ...store.system,
    extendClaim: (id, attempt, seconds) =>
      suppressRenewal ? Promise.resolve(false) : store.system.extendClaim(id, attempt, seconds),
    async failClaim(...args) {
      const recorded = await store.system.failClaim(...args);
      if (recorded && mode === 'after_followup') {
        send({ type: 'followup_effect' });
        await hold();
      }
      return recorded;
    },
  },
  signing: {
    runInviteSigner: run, runRemindSigner: run, runNotifyOutcome: run, runFinalise: run, expireDue: async () => 0, remindDue: async () => 0,

  },
  webhooks: { runFanOut: run, runDelivery: run },
  clock: { now: () => new Date(now) },
  logger: {
    info() {},
    warn(message, fields) { send({ type: 'log', message, attempt: fields?.attempt, code: fields?.error?.code }); },
    error(message) { send({ type: 'log', message }); },
  },
  retryDelaySeconds,
  leaseSeconds: Number(process.env.WORKER_TEST_LEASE ?? 60),
  ...(process.env.WORKER_TEST_TIMEOUT ? { jobTimeoutMs: Number(process.env.WORKER_TEST_TIMEOUT) } : {}),
  ...(process.env.WORKER_TEST_SHUTDOWN ? { shutdownGraceMs: Number(process.env.WORKER_TEST_SHUTDOWN) } : {}),
});

let stopping;
function shutdown() {
  if (!stopping) stopping = (async () => {
    const draining = worker.stop();
    send({ type: 'stopping' });
    await draining;
    await store.close();
    if (process.connected) process.disconnect();
  })();
  return stopping;
}
process.once('SIGTERM', () => { void shutdown(); });

process.on('message', async message => {
  if (message.type === 'resume') {
    release?.();
  } else if (message.type === 'stop') {
    await shutdown();
  } else if (message.type === 'start') {
    mode = message.mode;
    worker.start();
  } else if (message.type === 'tick') {
    now = message.now;
    mode = message.mode;
    suppressRenewal = message.suppressRenewal ?? false;
    try {
      const claimed = await worker.tick([message.kind]);
      send({ type: 'done', claimed });
    } catch {
      send({ type: 'error' });
    }
  }
});

send({ type: 'ready' });
