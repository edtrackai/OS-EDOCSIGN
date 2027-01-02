import { describe, expect, it } from 'vitest';
import { CreateSignatureRequestSchema, DeclineSchema, OfficePersonSchema, SaveAccountSchema, SENDER_CONFIRMATION, VoidRequestSchema } from '../index.js';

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

  it.each(['\u3164', '\u2800', '\u00ad', '\u200e', '\u115f\u1160', '\u{e0041}', '\ufe0f', '\u200d', '\u034f', ' \u2800\u3000\u3164 '])('refuses %j, which nobody can see, as a name or a title', (text) => {
    for (const change of [signer(text), { title: text }, { senderName: text }, { senderConfirmation: { ...base.senderConfirmation, confirmedBy: text } }]) expect(accepts(change)).toBe(false);
    expect(SaveAccountSchema.safeParse({ name: text }).success).toBe(false);
    expect(OfficePersonSchema.safeParse({ id: 'p1', name: text }).success).toBe(false);
    // Next to something that can be seen they are part of real names.
    expect(accepts({ senderName: 'A' + text + 'B' })).toBe(true);
  });

  it('says one thing about an empty name', () => {
    expect(SaveAccountSchema.safeParse({ name: ' ' }).error?.issues).toHaveLength(1);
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
