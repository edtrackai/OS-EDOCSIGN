import { expect, it } from 'vitest';
import { CreateSignatureRequestSchema, DeclineSchema, SENDER_CONFIRMATION } from '../index.js';

const base = {
  documentId: 'doc_' + 'a'.repeat(26), title: 'Agreement', senderName: 'Sender',
  signers: [{ key: 'one', name: 'Signer', email: 'signer@example.com' }],
  senderConfirmation: { version: SENDER_CONFIRMATION.version, accepted: true, confirmedBy: 'Sender' },
};

const forbidden = [0x202a,0x202b,0x202c,0x202d,0x202e,0x2066,0x2067,0x2068,0x2069,
  0x200b,0x2060,0x2061,0x2062,0x2063,0x2064,0xfeff];
const allowed = [0x200c,0x200d,0x200e,0x200f,0x061c];

it('rejects invisible and directional formatting characters in plain text', () => {
  for (const code of forbidden) {
    const character = String.fromCodePoint(code);
    for (const value of [`A${character}B`, `${character}Name`, `Name${character}`]) {
      expect(CreateSignatureRequestSchema.safeParse({...base,title:value}).success).toBe(false);
      expect(CreateSignatureRequestSchema.safeParse({...base,message:value}).success).toBe(false);
      expect(DeclineSchema.safeParse({reason:value}).success).toBe(false);
    }
  }
});

it('preserves formatting characters that real names need', () => {
  for (const code of allowed) {
    const name = `A${String.fromCodePoint(code)}B`;
    const result = CreateSignatureRequestSchema.parse({...base,signers:[{...base.signers[0],name}]});
    expect(result.signers[0]?.name).toBe(name);
    expect(DeclineSchema.parse({reason:name}).reason).toBe(name);
  }
});
