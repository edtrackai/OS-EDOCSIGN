import {createHash,createPublicKey,verify} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {ProofKeysSchema,ProofPayloadSchema,ProofSchema,type Proof,type ProofKey} from '../contract/index.js';

const hash=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
const rawPrefix=Buffer.from('302a300506032b6570032100','hex');

export type VerificationResult =
  | {status:'verified'}
  | {status:'invalid'}
  | {status:'compromised';compromisedAt:string};

/** The key from the list that signed this proof, or null when none of them did. */
export function proofKey(proof:Proof,keys:readonly ProofKey[]):ProofKey|null{
  const matches=keys.filter(key=>key.keyId===proof.keyId);
  if(matches.length!==1)return null;
  const entry=matches[0]!;
  const raw=Buffer.from(entry.publicKey,'base64url');
  if(hash(raw).slice(0,16)!==proof.keyId)return null;
  const publicKey=createPublicKey({key:Buffer.concat([rawPrefix,raw]),format:'der',type:'spki'});
  const bytes=Buffer.from(proof.payload,'base64url');
  return bytes.toString('base64url')===proof.payload&&verify(null,bytes,publicKey,Buffer.from(proof.signature,'base64url'))?entry:null;
}

export async function verifyFiles(sealedPath:string,certificatePath:string,proofPath:string,keysPath:string):Promise<VerificationResult>{
  const invalid:VerificationResult={status:'invalid'};
  const [sealed,certificate,proofBytes,keysBytes]=await Promise.all([sealedPath,certificatePath,proofPath,keysPath].map(path=>readFile(path)));
  try{
    const proof=ProofSchema.parse(JSON.parse(proofBytes!.toString('utf8')));
    const {keys}=ProofKeysSchema.parse(JSON.parse(keysBytes!.toString('utf8')));
    const entry=proofKey(proof,keys);
    if(!entry)return invalid;
    const bytes=Buffer.from(proof.payload,'base64url');
    const payload=ProofPayloadSchema.parse(JSON.parse(bytes.toString('utf8')));
    if(hash(sealed!)!==payload.sealedSha256||hash(certificate!)!==payload.certificateSha256)return invalid;
    return entry.status==='compromised'?{status:'compromised',compromisedAt:entry.compromisedAt}:{status:'verified'};
  }catch{return invalid;}
}

export function verificationMessage(result:VerificationResult):string{
  if(result.status==='invalid')return 'The files and proof do not verify under the supplied key list.';
  if(result.status==='compromised')return 'The files and signature match, but the key was reported as compromised at '+result.compromisedAt+
    '. The time inside the proof cannot be trusted either, because someone who stole the key can choose any time. Other evidence is needed.';
  return 'Ed25519 signature and supplied PDF hashes verified. The proof key holder signed the file fingerprints together with the completion time recorded by the service. This does not show when or whether the files were sent to anyone.';
}
