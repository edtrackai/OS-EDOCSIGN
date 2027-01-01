import {createHash,createPublicKey,randomBytes,verify} from 'node:crypto';
import {expect,it} from 'vitest';
import {ProofKeySchema} from '../../contract/index.js';
import {createProofSigner} from '../proof.js';

it('signs exact bytes with Ed25519 and publishes active and retired raw keys',()=>{
  const retired=createProofSigner(randomBytes(32)).keys()[0]!;
  const signer=createProofSigner(randomBytes(32),[Buffer.from(retired.publicKey,'base64url')]);
  const payload=Buffer.from('exact payload');
  const [active,old]=signer.keys();
  expect(old).toEqual({...retired,status:'retired'});
  expect(ProofKeySchema.parse(active)).toEqual(active);
  const raw=Buffer.from(active!.publicKey,'base64url');
  expect(active!.keyId).toBe(createHash('sha256').update(raw).digest('hex').slice(0,16));
  const key=createPublicKey({key:Buffer.concat([Buffer.from('302a300506032b6570032100','hex'),raw]),format:'der',type:'spki'});
  const signature=Buffer.from(signer.sign(payload),'base64url');
  expect(verify(null,payload,key,signature)).toBe(true);
  expect(verify(null,Buffer.from('different'),key,signature)).toBe(false);
});
