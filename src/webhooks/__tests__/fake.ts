import { randomBytes } from 'node:crypto';
import { ID_PREFIX, type AccountTx, type Caller, type Job, type Store, type StoredWebhookEndpoint,
  type IdempotencyRecord, type WebhookEvent, type WebhookService } from '../../contract/index.js';
import { createWebhookService } from '../index.js';
import type { Resolver, Transport } from '../network.js';

interface TestWebhookService extends WebhookService {
  runFanOut(job: Parameters<WebhookService['runFanOut']>[0], signal?: AbortSignal): Promise<void>;
  runDelivery(job: Parameters<WebhookService['runDelivery']>[0], signal?: AbortSignal): Promise<void>;
}

export function fixture(resolver?: Resolver, transport?: Transport) {
  const records = new Map<string, StoredWebhookEndpoint>();
  const idempotency = new Map<string, IdempotencyRecord>();
  const jobs: Job[] = [];
  const warnings: { message: string; fields?: Record<string, unknown> }[] = [];
  const locks = new Map<string, Promise<void>>();
  let counter = 0;
  let time = Date.parse('2027-01-01T00:00:00Z');
  const caller: Caller = { accountId: 'acc_' + 'a'.repeat(26), apiKeyId: 'key_' + 'a'.repeat(26), scopes: ['webhooks:manage'] };
  const other: Caller = { ...caller, accountId: 'acc_' + 'b'.repeat(26) };
  const store = {
    async forAccount<T>(accountId: string, work: (tx: AccountTx) => Promise<T>) {
      let release: (() => void) | undefined;
      const tx = {
        async insertWebhookEndpoint(endpoint: StoredWebhookEndpoint) { records.set(endpoint.id, endpoint); },
        async getWebhookEndpoint(id: string) {
          const record = records.get(id);
          return record?.accountId === accountId ? record : null;
        },
        async lockWebhookEndpoint(id: string) {
          const previous = locks.get(id);
          const locked = new Promise<void>(resolve => { release = resolve; });
          locks.set(id, locked);
          await previous;
          const record = records.get(id);
          return record?.accountId === accountId ? record : null;
        },
        async listWebhookEndpoints() { return [...records.values()].filter(record => record.accountId === accountId); },
        async updateWebhookEndpoint(endpoint: StoredWebhookEndpoint) { records.set(endpoint.id, endpoint); },
        async deleteWebhookEndpoint(id: string) {
          return records.get(id)?.accountId === accountId && records.delete(id);
        },
        async enqueue(job: Job) { jobs.push(job); },
        async beginIdempotent(key: string, fingerprint: string) {
          const existing = idempotency.get(accountId + key);
          if (existing) return existing;
          idempotency.set(accountId + key, { fingerprint, response: null });
          return null;
        },
        async finishIdempotent(key: string, response: { status: number; body: unknown }) {
          idempotency.get(accountId + key)!.response = response;
        },
      };
      try {
        return await work(tx as unknown as AccountTx);
      } finally {
        release?.();
      }
    },
  } as Store;
  const makeService = (): TestWebhookService => createWebhookService({
    store, clock: { now: () => new Date(time) },
    ids: { next: kind => ID_PREFIX[kind] + '_' + String(++counter).padStart(26, '0') },
    logger: { info() {}, warn(message, fields) { warnings.push({ message, fields }); }, error() {} }, encryptionKey: randomBytes(32),
    resolver: resolver ?? (async () => [{ address: '8.8.8.8', family: 4 }]),
    transport: transport ?? (async () => 204),
  });
  const service = makeService();
  const event: WebhookEvent = {
    id: 'evt_' + 'a'.repeat(26), type: 'request.sent', occurredAt: new Date(time).toISOString(),
    data: { requestId: 'req_' + 'a'.repeat(26), status: 'in_progress', signerId: null, metadata: { title: '£' } },
  };
  return {
    service, makeService, store, records, idempotency, jobs, caller, other, event, warnings,
    advance: (ms: number) => { time += ms; },
    now: () => time,
    create: (who = caller) => service.createEndpoint(who, { url: 'https://example.com/hooks', events: ['request.sent'] }),
    fanOut: () => service.runFanOut({ accountId: caller.accountId, kind: 'fan_out_event', event }),
    delivery: () => jobs[0] as Extract<Job, { kind: 'deliver_event' }>,
  };
}
