import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { EsignError, missingScope } from '../contract/index.js';
import type { ApiKeyService, Caller, Clock, IdGenerator, Store } from '../contract/index.js';

/** The account of software with customers of its own, for a key that may manage them and is not acting for one of them. */
export function productOf(caller: Caller) {
  if (caller.person || caller.keyAccountId) throw new EsignError('insufficient_scope');
  if (!caller.scopes.includes('accounts:manage')) throw missingScope('accounts:manage');
  return caller.accountId;
}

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
    async saveCustomer(caller, reference, name) {
      const id = await store.forAccount(productOf(caller), async tx => await tx.findCustomer(reference) ??
        tx.addCustomer(reference, { id: ids.next('account'), name, createdAt: clock.now().toISOString() }));
      return store.forAccount(id, async tx => {
        // Also software that makes the account whenever it needs it must not open it again without knowing.
        if (await tx.getClosure()) throw new EsignError('account_closed');
        const account = await tx.getAccount();
        if (account.name !== name) await tx.renameAccount(name);
        return { id, reference, name, createdAt: account.createdAt };
      });
    },
    async actFor(caller, reference) {
      const keyAccountId = productOf(caller);
      const accountId = await store.forAccount(keyAccountId, tx => tx.findCustomer(reference));
      return accountId === null ? null :
        { accountId, keyAccountId, apiKeyId: caller.apiKeyId, scopes: caller.scopes.filter(scope => scope !== 'accounts:manage') };
    },
  };
}

export { createProofSigner } from './proof.js';
