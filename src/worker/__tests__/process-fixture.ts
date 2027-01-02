import { fork, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, vi } from 'vitest';
import pg from 'pg';
import { EvidenceEventSchema, WebhookEventSchema, type Job, type StoredRequest } from '../../contract/index.js';
import { database } from '../../store/__tests__/database.js';

export const kinds = ['invite_signer', 'remind_signer', 'notify_outcome', 'finalise_request', 'finalise_with_answers', 'fan_out_event', 'deliver_event'] as const;

export function makeJob(kind: Job['kind'], requestId: string): Job {
  const accountId = 'acc_' + 'a'.repeat(26);
  const signerId = 'sgn_' + 'a'.repeat(26);
  const event = {
    id: 'evt_' + 'a'.repeat(26), type: 'request.sent' as const, occurredAt: new Date().toISOString(),
    data: { requestId, status: 'in_progress' as const, signerId: null, metadata: {} },
  };
  switch (kind) {
    case 'invite_signer': return { kind, accountId, requestId, signerId, linkGeneration: 1 };
    case 'remind_signer': return { kind, accountId, requestId, signerId, linkGeneration: 1, number: 1, dueAt: '2026-01-01T00:00:00.000Z' };
    case 'notify_outcome': return { kind, accountId, requestId, signerId };
    case 'finalise_request':
    case 'finalise_with_answers': return { kind, accountId, requestId };
    case 'send_batch_row': return { kind, accountId, batchId: 'bat_' + 'a'.repeat(26), row: 1, round: 1 };
    case 'fan_out_event': return { kind, accountId, event };
    case 'deliver_event': return { kind, accountId, event, endpointId: 'whe_' + 'a'.repeat(26), deliveryId: 'dlv_' + 'a'.repeat(26) };
  }
}

type Message = { type: string; message?: string; attempt?: number; code?: string; claimed?: boolean };
class ProcessWorker {
  readonly child: ChildProcess;
  readonly messages: Message[] = [];
  readonly exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;

  constructor(serviceUrl: string, seconds: number, timeoutMs?: number, shutdownMs?: number, smtpPort?: number) {
    this.child = fork(fileURLToPath(new URL('./child.mjs', import.meta.url)), [], {
      execArgv: ['--experimental-strip-types'],
      env: { ...process.env, WORKER_TEST_DB: serviceUrl, WORKER_TEST_LEASE: String(seconds), ...(timeoutMs === undefined ? {} : { WORKER_TEST_TIMEOUT: String(timeoutMs) }),
        ...(shutdownMs === undefined ? {} : { WORKER_TEST_SHUTDOWN: String(shutdownMs) }),
        ...(smtpPort === undefined ? {} : { WORKER_TEST_SMTP_PORT: String(smtpPort) }) },
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    this.child.on('message', message => this.messages.push(message as Message));
    this.exited = new Promise(resolve => this.child.once('exit', (code, signal) => resolve({ code, signal })));
  }

  async receive(type: string): Promise<Message> {
    return vi.waitFor(() => {
      const index = this.messages.findIndex(message => message.type === type);
      if (index !== -1) return this.messages.splice(index, 1)[0]!;
      if (this.child.exitCode !== null || this.child.signalCode !== null) throw new Error('Worker exited before ' + type);
      if (this.messages.some(message => message.type === 'error')) throw new Error('Worker tick failed');
      throw new Error('Waiting for worker ' + type);
    }, { timeout: 5000, interval: 10 });
  }

  tick(kind: Job['kind'], mode = 'success', now = Date.now(), suppressRenewal = false) {
    this.child.send({ type: 'tick', kind, mode, now, suppressRenewal });
  }

  start(mode: string) { this.child.send({ type: 'start', mode }); }

  stop() { this.child.send({ type: 'stop' }); return this.exited; }

  terminate() { this.child.kill('SIGTERM'); return this.exited; }

  resume() { this.child.send({ type: 'resume' }); }

  async kill() {
    this.child.kill('SIGKILL');
    expect((await this.exited).signal).toBe('SIGKILL');
  }

  async close() {
    if (this.child.exitCode !== null || this.child.signalCode !== null) return;
    this.child.send({ type: 'resume' });
    this.child.send({ type: 'stop' });
    const exited = await Promise.race([this.exited.then(() => true), delay(2000).then(() => false)]);
    if (!exited) { this.child.kill('SIGKILL'); await this.exited; }
  }
}

export async function processFixture() {
  const db = await database();
  const admin = new pg.Client({ connectionString: db.adminUrl });
  await admin.connect();
  const workers = new Set<ProcessWorker>();
  return {
    db, admin,
    async worker(seconds = 60, timeoutMs?: number, shutdownMs?: number, smtpPort?: number) {
      const worker = new ProcessWorker(db.serviceUrl, seconds, timeoutMs, shutdownMs, smtpPort);
      workers.add(worker);
      await worker.receive('ready');
      return worker;
    },
    async enqueue(job: Job, runAt?: string) {
      if (job.kind === 'finalise_request' || job.kind === 'finalise_with_answers') {
        await db.blobs.put(job.accountId, 'original', Buffer.from('a'));
        await db.blobs.put(job.accountId, 'presented', Buffer.from('a'));
      }
      await db.store.forAccount(job.accountId, async tx => {
        if (job.kind === 'finalise_request' || job.kind === 'finalise_with_answers') {
          const at = new Date().toISOString();
          const record: StoredRequest = {
            accountId: job.accountId,
            request: {
              id: job.requestId, documentId: 'doc_' + job.requestId.slice(4), title: 'Agreement',
              message: null, senderName: 'Sender', status: 'completing', signers: [],
              placement: { mode: 'signature_page' }, metadata: {}, expiresAt: at, createdAt: at,
              sentAt: at, completedAt: null, problem: null, warnings: [],
              hashes: { original: 'a'.repeat(64), presented: 'a'.repeat(64), sealed: null, certificate: null, proof: null },
            },
            signerSecrets: [], placementRevision:0,placementTokenHash: null, placementTokenExpiresAt: null,
            placementTokenCreatedAt: null, sealedBlobKey: null, certificateBlobKey: null, proof: null,
          };
          await tx.insertDocument({
            accountId: job.accountId, id: record.request.documentId, filename: 'document.pdf',
            sha256: 'a'.repeat(64), presentedSha256: 'a'.repeat(64), byteSize: 1,
            pages: [{ widthPt: 600, heightPt: 800 }], createdAt: at, blobKey: 'original', presentedBlobKey: 'presented',
          });
          await tx.insertRequest(record);
        }
        await tx.enqueue(job, runAt);
      });
    },
    async expire() { await admin.query("UPDATE esign.jobs SET lease=clock_timestamp()-interval '1 second' WHERE lease IS NOT NULL"); },
    async rows() { return (await admin.query("SELECT id,attempt,tries,failed,error,lease,due FROM esign.jobs WHERE data->'event'->>'type' IS DISTINCT FROM 'request.completion_failed'")).rows; },
    async effects(phase: 'success' | 'failure') {
      if (phase === 'success') return Number((await admin.query("SELECT count(*) FROM esign.idempotency WHERE id LIKE 'worker-test:success:%'")).rows[0].count);
      const evidence = (await admin.query("SELECT data FROM esign.evidence WHERE data->>'type'='completion_failed'")).rows;
      const events = (await admin.query("SELECT data->'event' AS event FROM esign.jobs WHERE data->'event'->>'type'='request.completion_failed'")).rows;
      const problems = (await admin.query("SELECT id FROM esign.requests WHERE data->'request'->>'problem'='completion_failed'")).rows;
      expect(events).toHaveLength(evidence.length);
      expect(problems).toHaveLength(evidence.length);
      for (const row of evidence) expect(EvidenceEventSchema.parse(row.data).type).toBe('completion_failed');
      for (const row of events) expect(WebhookEventSchema.parse(row.event).type).toBe('request.completion_failed');
      return evidence.length;
    },
    async close() {
      await Promise.all([...workers].map(worker => worker.close()));
      await admin.end();
      await db.close();
    },
  };
}
