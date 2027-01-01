import {createHash,createPrivateKey,createPublicKey,sign} from 'node:crypto';
import {ProofKeySchema, type ProofSigner, type ProofKey} from '../contract/index.js';

const privatePrefix=Buffer.from('302e020100300506032b657004220420','hex');
const publicPrefix=Buffer.from('302a300506032b6570032100','hex');

export interface CompromisedProofKey {
  publicKey: Uint8Array;
  compromisedAt: string;
}

function entry(raw:Buffer,status:'active'|'retired'):ProofKey {
  if(raw.length!==32)throw new Error('Invalid proof public key');
  return {algorithm:'Ed25519',keyId:createHash('sha256').update(raw).digest('hex').slice(0,16),
    publicKey:raw.toString('base64url'),status};
}

export function createProofSigner(seed:Uint8Array,retired:readonly (Uint8Array|CompromisedProofKey)[]=[]):ProofSigner {
  if(seed.byteLength!==32)throw new Error('PROOF_SIGNING_KEY must contain 32 bytes');
  const key=createPrivateKey({key:Buffer.concat([privatePrefix,seed]),format:'der',type:'pkcs8'});
  const encoded=createPublicKey(key).export({format:'der',type:'spki'});
  if(!encoded.subarray(0,publicPrefix.length).equals(publicPrefix))throw new Error('Invalid Ed25519 public key');
  const active=entry(encoded.subarray(publicPrefix.length),'active');
  const entries:ProofKey[]=[active];
  for(const historical of retired){
    const candidate=historical instanceof Uint8Array
      ? entry(Buffer.from(historical),'retired')
      : ProofKeySchema.parse({...entry(Buffer.from(historical.publicKey),'retired'),status:'compromised',compromisedAt:historical.compromisedAt});
    if(candidate.keyId===active.keyId&&candidate.status==='compromised')
      throw new Error('PROOF_COMPROMISED_PUBLIC_KEYS cannot contain the active signing key; rotate PROOF_SIGNING_KEY first');
    if(entries.some(k=>k.keyId===candidate.keyId))
      throw new Error('PROOF_RETIRED_PUBLIC_KEYS and PROOF_COMPROMISED_PUBLIC_KEYS must contain distinct historical keys');
    entries.push(candidate);
  }
  return {sign:payload=>sign(null,payload,key).toString('base64url'),keys:()=>entries.map(k=>({...k}))};
}
