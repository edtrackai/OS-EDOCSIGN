import { createHash, randomBytes } from 'node:crypto';
import { expect, test } from 'vitest';
import type { AccountTx, Store, StoredApiKey } from '../../contract/index.js';
import { createApiKeyService } from '../index.js';

test('keys contain random bytes, store only hashes and reject invalid or inactive keys', async () => {
  const records: StoredApiKey[] = [];
  let now = new Date('2026-01-01T00:00:00Z');
  const store = {
    system: { insertAccount: async () => {}, findApiKeyByHash: async (hash: string) => records.find(r => r.keyHash === hash) ?? null },
    forAccount: async <T>(account: string, work: (tx: AccountTx) => Promise<T>) => work({
      async insertApiKey(key: StoredApiKey) { expect(key.accountId).toBe(account); records.push(key); },
      async findCustomer(reference: string) { return account === records[0]?.accountId && reference === 'customer-1' ? 'customer account' : null; },
      async revokeApiKey(id: string, instant: string) {
        const record = records.find(r => r.accountId === account && r.id === id);
        if (!record) return false;
        record.revokedAt = instant;
        return true;
      },
    } as unknown as AccountTx),
  } as unknown as Store;
  const keys = createApiKeyService({ store, clock: { now: () => now }, ids: { next: kind => kind + randomBytes(16).toString('hex') } });
  const account = await keys.createAccount('Example');
  const input = { accountId: account.id, label: 'Key', scopes: ['documents:read'] as const, expiresAt: '2026-01-02T00:00:00Z' };
  const first = await keys.createKey({ ...input, scopes: [...input.scopes] });
  const second = await keys.createKey({ ...input, scopes: [...input.scopes] });
  expect(first.plaintext).toMatch(/^esk_[A-Za-z0-9_-]{43}$/);
  expect(first.plaintext).not.toBe(second.plaintext);
  expect(records[0]?.keyHash).toBe(createHash('sha256').update(first.plaintext).digest('hex'));
  expect(JSON.stringify(records)).not.toContain(first.plaintext);
  expect(await keys.authenticate(first.plaintext)).toEqual({ accountId: account.id, apiKeyId: first.apiKeyId, scopes: input.scopes });
  // A key of one account reaches no others, and a product's key loses that power inside a customer's account.
  const caller = { accountId: account.id, apiKeyId: first.apiKeyId, scopes: ['documents:read', 'sessions:create'] as const };
  for (const wrong of [caller, { ...caller, scopes: ['accounts:manage'] as const, keyAccountId: 'another' }]) {
    await expect(keys.saveCustomer(wrong, 'customer-1', 'Name')).rejects.toMatchObject({ code: 'insufficient_scope' });
    await expect(keys.actFor(wrong, 'customer-1')).rejects.toMatchObject({ code: 'insufficient_scope' });
  }
  const product = { ...caller, scopes: [...caller.scopes, 'accounts:manage'] as const };
  expect(await keys.actFor(product, 'customer-1')).toEqual({ accountId: 'customer account', keyAccountId: account.id, apiKeyId: first.apiKeyId, scopes: caller.scopes });
  expect(await keys.actFor(product, 'customer-2')).toBeNull();
  expect(await keys.authenticate('')).toBeNull();
  expect(await keys.authenticate('esk_' + randomBytes(32).toString('base64url'))).toBeNull();
  await keys.revokeKey(account.id, first.apiKeyId);
  expect(await keys.authenticate(first.plaintext)).toBeNull();
  now = new Date(input.expiresAt);
  expect(await keys.authenticate(second.plaintext)).toBeNull();
});
