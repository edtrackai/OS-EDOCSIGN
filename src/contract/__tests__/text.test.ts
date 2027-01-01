import { describe, expect, it } from 'vitest';
import { CreateSignatureRequestSchema, DeclineSchema, SENDER_CONFIRMATION, VoidRequestSchema } from '../index.js';

const base = {
  documentId: 'doc_' + 'a'.repeat(26),
  title: 'Agreement',
  senderName: 'Sender',
  signers: [{ key: 'one', name: 'Signer', email: 'signer@example.com' }],
  senderConfirmation: { version: SENDER_CONFIRMATION.version, accepted: true, confirmedBy: 'Sender' },
};
const accepts = (change: object) => CreateSignatureRequestSchema.safeParse({ ...base, ...change }).success;
const signer = (name: string) => ({ signers: [{ ...base.signers[0], name }] });

describe('text the database and email headers can hold', () => {
  it.each(['\u0000', 'a\u0000b', 'a\r\nBcc: b', 'a\nb', 'a\u2028b', 'a\ud800b', 'a\u0085b'])('refuses %j in one-line fields', (text) => {
    expect(accepts(signer(text))).toBe(false);
    expect(accepts({ title: text })).toBe(false);
    expect(accepts({ senderName: text })).toBe(false);
    expect(accepts({ metadata: { [text]: 'value' } })).toBe(false);
  });

  it.each(['Zoë Ångström', '山田 太郎', 'محمد علي', "O'Neill-Smith", '👩‍💼 Ana'])('accepts the name %s', (name) => {
    expect(accepts(signer(name))).toBe(true);
  });

  it('allows line breaks in longer text, but not control characters', () => {
    expect(accepts({ message: 'First line\r\n\tSecond line' })).toBe(true);
    expect(accepts({ message: 'a\u0000b' })).toBe(false);
    expect(VoidRequestSchema.safeParse({ reason: 'a\u0007b' }).success).toBe(false);
    expect(DeclineSchema.safeParse({ reason: 'One\nTwo' }).success).toBe(true);
  });

  it("keeps the caller's own metadata exactly as sent", () => {
    const metadata = { reference: '  A-1 \n' };
    expect(CreateSignatureRequestSchema.parse({ ...base, metadata }).metadata).toEqual(metadata);
  });
});
