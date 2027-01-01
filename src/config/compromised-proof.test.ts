import { randomBytes } from 'node:crypto';
import { expect, it } from 'vitest';
import { readConfig } from './index.js';
import { createProofSigner } from '../keys/proof.js';
import { ProofKeysSchema } from '../contract/index.js';

function env() {
  return {
    DATABASE_URL: 'postgres://service@localhost/test', BASE_URL: 'http://localhost:3000',
    LINK_KEY: randomBytes(32).toString('base64'), WEBHOOK_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
    PROOF_SIGNING_KEY: randomBytes(32).toString('base64'), SMTP_HOST: 'localhost', SMTP_FROM: 'sender@example.com',
  };
}

it('publishes compromised keys with their reported time and rejects a compromised active key', () => {
  const settings = env();
  const old = createProofSigner(randomBytes(32)).keys()[0]!;
  const compromisedAt = '2026-01-01T00:00:00Z';
  const config = readConfig({ ...settings, PROOF_COMPROMISED_PUBLIC_KEYS: JSON.stringify([{ publicKey: old.publicKey, compromisedAt }]) });
  const keys = createProofSigner(config.proofSigningKey, config.proofRetiredPublicKeys).keys();
  expect(ProofKeysSchema.parse({ keys }).keys).toContainEqual({ ...old, status: 'compromised', compromisedAt });
  const active = createProofSigner(Buffer.from(settings.PROOF_SIGNING_KEY, 'base64')).keys()[0]!;
  expect(() => readConfig({ ...settings, PROOF_COMPROMISED_PUBLIC_KEYS: JSON.stringify([{ publicKey: active.publicKey, compromisedAt }]) }))
    .toThrow(/PROOF_COMPROMISED_PUBLIC_KEYS.*active/i);
  expect(() => readConfig({ ...settings, PROOF_RETIRED_PUBLIC_KEYS: old.publicKey,
    PROOF_COMPROMISED_PUBLIC_KEYS: JSON.stringify([{publicKey:old.publicKey,compromisedAt}]) })).toThrow('distinct');
  for (const value of ['not JSON', JSON.stringify([{ publicKey: old.publicKey, compromisedAt: 'not a date' }]), JSON.stringify([{ publicKey: 'bad', compromisedAt }]), JSON.stringify([{publicKey:old.publicKey,compromisedAt:'9999-01-01T00:00:00Z'}])]) {
    expect(() => readConfig({ ...settings, PROOF_COMPROMISED_PUBLIC_KEYS: value })).toThrow('PROOF_COMPROMISED_PUBLIC_KEYS');
  }
});
