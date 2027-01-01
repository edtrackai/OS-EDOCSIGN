import type { Proof, ProofKeys, ProofPayload } from '../../src/contract/index.js';
export function verifyProof(proof: Proof, keys: ProofKeys):
  | { record: ProofPayload; status: 'verified' }
  | { record: ProofPayload; status: 'compromised'; compromisedAt: string };
