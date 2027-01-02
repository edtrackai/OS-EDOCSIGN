import { randomBytes } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import type { ApiKeyService } from '../contract/index.js';
import { retryFailed, runKeyCommand, validateCommand } from '../cli/index.js';

it('creates accounts and keys and revokes only the requested key', async () => {
  const accountId = 'acc_' + 'a'.repeat(26);
  const apiKeyId = 'key_' + 'b'.repeat(26);
  const plaintext = randomBytes(32).toString('base64url');
  const keys: ApiKeyService = {
    createAccount: vi.fn(async name => ({ id: accountId, name, createdAt: new Date(0).toISOString() })),
    createKey: vi.fn(async () => ({ apiKeyId, plaintext })),
    revokeKey: vi.fn(async () => true),
    authenticate: vi.fn(async () => null),
    saveCustomer: vi.fn(),
    actFor: vi.fn(),
  };
  const write = vi.fn();
  await runKeyCommand(['create-account', 'Test account'], keys, write);
  expect(write).toHaveBeenLastCalledWith(accountId);
  await runKeyCommand(['create-key', accountId, 'Test key', 'requests:read'], keys, write);
  expect(keys.createKey).toHaveBeenCalledExactlyOnceWith({ accountId, label: 'Test key', scopes: ['requests:read'], expiresAt: null });
  expect(write).toHaveBeenLastCalledWith(JSON.stringify({ apiKeyId, plaintext }));
  await runKeyCommand(['revoke-key', accountId, apiKeyId], keys, write);
  expect(keys.revokeKey).toHaveBeenCalledExactlyOnceWith(accountId, apiKeyId);
  await expect(runKeyCommand(['create-key', accountId, 'Test key', 'invalid'], keys, write)).rejects.toThrow('Unknown API scope');
  expect(keys.createKey).toHaveBeenCalledTimes(1);
  await runKeyCommand(['create-key', accountId, 'Expiring key', 'requests:read', '2030-01-01'], keys, write);
  expect(keys.createKey).toHaveBeenLastCalledWith({ accountId, label: 'Expiring key', scopes: ['requests:read'], expiresAt: '2030-01-01T00:00:00.000Z' });
  await expect(runKeyCommand(['create-key', accountId, 'Invalid expiry', 'requests:read', '2030-02-30'], keys, write)).rejects.toThrow('Expiry date');
  expect(keys.createKey).toHaveBeenCalledTimes(2);
  vi.mocked(keys.revokeKey).mockResolvedValueOnce(false);
  await expect(runKeyCommand(['revoke-key', accountId, apiKeyId], keys, write)).rejects.toThrow('Key not found');
  expect(() => validateCommand(['unknown'])).toThrow('Usage');
  expect(() => validateCommand(['serve', 'extra'])).toThrow('Usage');
  // Only an exact word may decide whether anything goes out.
  for (const value of ['send', 'hold']) expect(validateCommand(['serve', '--outgoing-work=' + value])).toBe('serve');
  for (const value of ['', 'Hold', 'hold ', 'no']) expect(() => validateCommand(['serve', '--outgoing-work=' + value])).toThrow('Usage');
});

it('makes permanently failed jobs due again and prints the count', async () => {
  const retryFailedJobs = vi.fn(async () => 4);
  const write = vi.fn();
  expect(validateCommand(['retry-failed'])).toBe('retry-failed');
  await retryFailed({ retryFailedJobs }, write);
  expect(retryFailedJobs).toHaveBeenCalledExactlyOnceWith();
  expect(write).toHaveBeenCalledExactlyOnceWith('Made 4 failed jobs due again.');
});
