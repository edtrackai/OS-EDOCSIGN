import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { ApiKeyService, Clock, IdGenerator, Store } from '../contract/index.js';

export function createApiKeyService({ store, clock, ids }: {
  store: Store; clock: Clock; ids: IdGenerator;
}): ApiKeyService {
  const hash = (value: string) => createHash('sha256').update(value).digest('hex');
  return {
    async createAccount(name) {
      const account = { id: ids.next('account'), name, createdAt: clock.now().toISOString() };
      await store.system.insertAccount(account);
      return account;
    },
    async createKey(input) {
      const plaintext = 'esk_' + randomBytes(32).toString('base64url');
      const apiKeyId = ids.next('apiKey');
      await store.forAccount(input.accountId, tx => tx.insertApiKey({
        ...input, id: apiKeyId, keyHash: hash(plaintext),
        createdAt: clock.now().toISOString(), revokedAt: null,
      }));
      return { apiKeyId, plaintext };
    },
    revokeKey(accountId, apiKeyId) {
      return store.forAccount(accountId, tx => tx.revokeApiKey(apiKeyId, clock.now().toISOString()));
    },
    async authenticate(plaintext) {
      if (!/^esk_[A-Za-z0-9_-]{43}$/.test(plaintext)) return null;
      const digest = hash(plaintext);
      const record = await store.system.findApiKeyByHash(digest);
      if (!record || !/^[0-9a-f]{64}$/.test(record.keyHash) ||
          !timingSafeEqual(Buffer.from(record.keyHash), Buffer.from(digest)) ||
          record.revokedAt !== null ||
          (record.expiresAt !== null && !(Date.parse(record.expiresAt) > clock.now().getTime()))) return null;
      return { accountId: record.accountId, apiKeyId: record.id, scopes: record.scopes };
    },
  };
}

export { createProofSigner } from './proof.js';
