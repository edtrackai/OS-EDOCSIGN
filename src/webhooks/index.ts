import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomInt } from 'node:crypto';
import {
  CreateWebhookEndpointSchema, EsignError, ID_PREFIX, LIMITS, WebhookEndpointSchema,
  type Clock, type IdGenerator, type Logger, type Store, type StoredWebhookEndpoint, type WebhookService,
} from '../contract/index.js';
import { ConnectionFailure, DNS_TIMEOUT_MS, DELIVERY_NETWORK_TIMEOUT_MS, defaultResolver, defaultTransport, deliverToAddresses, resolveTarget, withinDeadline, type PrepareRequest, type Resolver, type Transport } from './network.js';

export interface CancellableWebhookService extends WebhookService {
  runFanOut(job: Parameters<WebhookService['runFanOut']>[0], signal?: AbortSignal): Promise<void>;
  runDelivery(job: Parameters<WebhookService['runDelivery']>[0], signal?: AbortSignal): Promise<void>;
}

interface Options {
  store: Store;
  clock: Clock;
  ids: IdGenerator;
  logger: Logger;
  encryptionKey: Uint8Array;
  resolver?: Resolver;
  transport?: Transport;
}

const delays = [30, 120, 600, 1800, 7200, 21600, 43200, 86400, 86400];
export function retryDelaySeconds(attempt: number): number | null {
  const delay = delays[attempt - 1];
  return delay === undefined ? null : delay + randomInt(-Math.floor(delay / 10), Math.floor(delay / 10) + 1);
}

const associatedData = (accountId: string, endpointId: string) => Buffer.from(JSON.stringify([accountId, endpointId]));

/** Fails when the value was encrypted under another key. */
export function readWebhookSecret(key: Uint8Array, endpoint: Pick<StoredWebhookEndpoint, 'id' | 'accountId'>, value: string): Buffer {
  try {
    const bytes = Buffer.from(value, 'base64');
    if (bytes.length !== 60 || bytes.toString('base64') !== value) throw new Error();
    const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
    cipher.setAAD(associatedData(endpoint.accountId, endpoint.id));
    cipher.setAuthTag(bytes.subarray(12, 28));
    return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]);
  } catch {
    throw new EsignError('internal_error');
  }
}

export function createWebhookService({
  store, clock, ids, logger, encryptionKey, resolver = defaultResolver, transport = defaultTransport,
}: Options): CancellableWebhookService {
  if (encryptionKey.byteLength !== 32) throw new Error('Webhook encryption key must be 32 bytes');
  const key = Buffer.from(encryptionKey);

  function encrypt(accountId: string, endpointId: string, secret: Buffer): string {
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(associatedData(accountId, endpointId));
    const ciphertext = Buffer.concat([cipher.update(secret), cipher.final()]);
    return Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]).toString('base64');
  }

  const decrypt = (endpoint: StoredWebhookEndpoint, value: string) => readWebhookSecret(key, endpoint, value);

  return {
    async createEndpoint(caller, input) {
      const parsed = CreateWebhookEndpointSchema.safeParse(input);
      if (!parsed.success) throw new EsignError('invalid_request');
      await withinDeadline(resolveTarget(parsed.data.url, resolver), AbortSignal.timeout(DNS_TIMEOUT_MS));
      const id = ids.next('webhookEndpoint');
      const secret = randomBytes(32);
      const endpoint = {
        id, accountId: caller.accountId, url: parsed.data.url,
        events: [...new Set(parsed.data.events)], createdAt: clock.now().toISOString(),
        secretCiphertext: encrypt(caller.accountId, id, secret),
        previousSecretCiphertext: null, previousSecretExpiresAt: null,
      };
      await store.forAccount(caller.accountId, async tx => {
        if ((await tx.listWebhookEndpoints()).length >= LIMITS.webhookEndpoints) throw new EsignError('webhook_endpoint_limit');
        await tx.insertWebhookEndpoint(endpoint);
      });
      return { ...WebhookEndpointSchema.parse(endpoint), secret: 'whsec_' + secret.toString('base64') };
    },

    async listEndpoints(caller) {
      return store.forAccount(caller.accountId, async tx =>
        (await tx.listWebhookEndpoints()).map(endpoint => WebhookEndpointSchema.parse(endpoint)));
    },

    async deleteEndpoint(caller, endpointId) {
      await store.forAccount(caller.accountId, async tx => {
        if (!await tx.deleteWebhookEndpoint(endpointId)) throw new EsignError('not_found');
      });
    },

    async rotateSecret(caller, endpointId, { revokePrevious }) {
      return store.forAccount(caller.accountId, async tx => {
        const endpoint = await tx.lockWebhookEndpoint(endpointId);
        if (!endpoint) throw new EsignError('not_found');
        const now = clock.now();
        if (!revokePrevious && endpoint.previousSecretExpiresAt && Date.parse(endpoint.previousSecretExpiresAt) > +now) {
          throw new EsignError('invalid_state');
        }
        const secret = randomBytes(32);
        await tx.updateWebhookEndpoint({
          ...endpoint,
          previousSecretCiphertext: revokePrevious ? null : endpoint.secretCiphertext,
          previousSecretExpiresAt: revokePrevious ? null : new Date(+now + 86_400_000).toISOString(),
          secretCiphertext: encrypt(caller.accountId, endpointId, secret),
        });
        return { secret: 'whsec_' + secret.toString('base64') };
      });
    },

    async runFanOut(job, signal) {
      signal?.throwIfAborted();
      await store.forAccount(job.accountId, async tx => {
        signal?.throwIfAborted();
        const endpoints = await tx.listWebhookEndpoints();
        for (const endpoint of endpoints) {
          signal?.throwIfAborted();
          if (!endpoint.events.includes(job.event.type)) continue;
          const fingerprint = createHash('sha256').update(JSON.stringify([job.event.id, endpoint.id])).digest('hex');
          const idempotencyKey = 'webhook-fanout:' + fingerprint;
          const existing = await tx.beginIdempotent(idempotencyKey, fingerprint, clock.now().toISOString());
          signal?.throwIfAborted();
          if (existing) continue;
          // A replay after idempotency cleanup must still have the same delivery id.
          await tx.enqueue({
            kind: 'deliver_event', accountId: job.accountId, endpointId: endpoint.id,
            deliveryId: ID_PREFIX.delivery + '_' + fingerprint.slice(0, 26), event: job.event,
          });
          signal?.throwIfAborted();
          await tx.finishIdempotent(idempotencyKey, { status: 200, body: null });
        }
        signal?.throwIfAborted();
      });
    },

    async runDelivery(job, parentSignal) {
      parentSignal?.throwIfAborted();
      const fields = { accountId: job.accountId, endpointId: job.endpointId, deliveryId: job.deliveryId };
      let reason = 'endpoint_lookup_failed';
      let status: number;
      try {
        const endpoint = await store.forAccount(job.accountId, async tx => {
          parentSignal?.throwIfAborted();
          return tx.getWebhookEndpoint(job.endpointId);
        });
        parentSignal?.throwIfAborted();
        if (!endpoint) return;
        reason = 'current_secret_unreadable';
        // Diagnose a lost encryption key even when the receiver cannot be reached.
        decrypt(endpoint, endpoint.secretCiphertext);
        const networkLimit = AbortSignal.timeout(DELIVERY_NETWORK_TIMEOUT_MS);
        const signal = parentSignal ? AbortSignal.any([parentSignal, networkLimit]) : networkLimit;
        signal.throwIfAborted();
        reason = 'address_check_failed';
        const dnsLimit = AbortSignal.any([signal, AbortSignal.timeout(DNS_TIMEOUT_MS)]);
        const target = await withinDeadline(resolveTarget(endpoint.url, resolver), dnsLimit);
        const body = Buffer.from(JSON.stringify(job.event));
        status = await deliverToAddresses(async input => {
          // Lock only while preparing and initiating the HTTP request, never while
          // connecting or awaiting a response. Rotation and deletion use the same row.
          const prepare: PrepareRequest = send => store.forAccount(job.accountId, async tx => {
            signal.throwIfAborted();
            reason = 'endpoint_lookup_failed';
            const current = await tx.lockWebhookEndpoint(job.endpointId);
            signal.throwIfAborted();
            if (!current) return false;
            if (current.url !== endpoint.url) throw new EsignError('internal_error');
            reason = 'signing_failed';
            const now = clock.now();
            const seconds = Math.floor(+now / 1000);
            if (!Number.isSafeInteger(seconds) || seconds < 0) throw new EsignError('internal_error');
            const timestamp = String(seconds);
            reason = 'current_secret_unreadable';
            const secrets = [decrypt(current, current.secretCiphertext)];
            reason = 'signing_failed';
            if (current.previousSecretCiphertext && current.previousSecretExpiresAt &&
                Date.parse(current.previousSecretExpiresAt) > +now) {
              try {
                secrets.push(decrypt(current, current.previousSecretCiphertext));
              } catch {
                logger.warn('webhook_previous_secret_unreadable', fields);
              }
            }
            const signature = secrets.map(secret =>
              'v1,' + createHmac('sha256', secret).update(job.deliveryId + '.' + timestamp + '.').update(body).digest('base64')
            ).join(' ');
            reason = 'delivery_failed';
            signal.throwIfAborted();
            send({
              'content-type': 'application/json',
              'content-length': String(body.length),
              'webhook-id': job.deliveryId,
              'webhook-timestamp': timestamp,
              'webhook-signature': signature,
            });
            return true;
          });
          reason = 'delivery_failed';
          if (transport === defaultTransport) return transport({ ...input, prepare });
          // Test transports start immediately, with the same prepared bytes and headers.
          let result: Promise<number> | undefined;
          const ready = await prepare(headers => {
            result = transport({ ...input, headers });
            void result.catch(() => {});
          });
          return ready ? result! : 204;
        }, { url: target.url, signal, body, headers: {} }, target.addresses);
      } catch (error) {
        if (error instanceof ConnectionFailure) reason = 'connection_failed';
        logger.warn('webhook_delivery_failed', { ...fields, reason, error });
        if(error instanceof EsignError&&error.code==='unavailable')throw error;
        if (reason === 'address_check_failed' && error instanceof EsignError && error.code === 'webhook_url_not_allowed') {
          throw new EsignError('webhook_url_not_allowed');
        }
        if (reason === 'current_secret_unreadable') {
          // Worker diagnostics retain this fixed code in the failed job.
          throw Object.assign(new Error('Current webhook secret cannot be decrypted.'), { code: 'EWHSEC_CURRENT_UNREADABLE' });
        }
        if (reason === 'signing_failed' || reason === 'endpoint_lookup_failed') throw new EsignError('internal_error');
        throw new EsignError('unavailable');
      }
      if (!Number.isInteger(status) || status < 100 || status > 599) {
        logger.warn('webhook_delivery_failed', { ...fields, reason: 'invalid_response' });
        throw new EsignError('unavailable');
      }
      if (status < 200 || status >= 300) {
        logger.warn('webhook_delivery_failed', { ...fields, status });
        throw new EsignError('unavailable');
      }
    },
  };
}
