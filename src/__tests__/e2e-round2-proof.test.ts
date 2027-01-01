import { createPublicKey, verify, generateKeyPairSync } from 'node:crypto';
import { expect,it } from 'vitest';
import { mkdtemp,writeFile,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FilesViewSchema, LIMITS, ProofKeysSchema, ProofPayloadSchema, ProofSchema, type ProofKey, type SignedFile } from '../contract/index.js';
import { databaseUrl } from '../store/__tests__/database.js';
import { integration } from './integration-fixture.js';
import { completed,create,emailed,linkCall,operator,signer } from './round-two-fixture.js';
import { sha256,signFromLink } from '../../examples/outside-client/client.mjs';

function verifyFiles(files:Record<SignedFile,Uint8Array>,key:ProofKey) {
  const proof=ProofSchema.parse(JSON.parse(Buffer.from(files.proof).toString('utf8')));
  const raw=Buffer.from(key.publicKey,'base64url');
  expect(sha256(raw).slice(0,16)).toBe(proof.keyId);
  expect(key.keyId).toBe(proof.keyId);
  const publicKey=createPublicKey({key:Buffer.concat([Buffer.from('302a300506032b6570032100','hex'),raw]),format:'der',type:'spki'});
  const payload=Buffer.from(proof.payload,'base64url');
  expect(verify(null,payload,publicKey,Buffer.from(proof.signature,'base64url'))).toBe(true);
  const data=ProofPayloadSchema.parse(JSON.parse(payload.toString('utf8')));
  expect(sha256(files.sealed)).toBe(data.sealedSha256);
  expect(sha256(files.certificate)).toBe(data.certificateSha256);
  return data;
}
function changed(bytes:Uint8Array){const copy=Uint8Array.from(bytes);copy[0]=copy[0]!^1;return copy;}

it.skipIf(!databaseUrl)('both signers receive independently verifiable files after restart',async()=>{
  const retired=generateKeyPairSync('ed25519').publicKey.export({format:'der',type:'spki'}).subarray(-32).toString('base64url');
  const compromised=generateKeyPairSync('ed25519').publicKey.export({format:'der',type:'spki'}).subarray(-32).toString('base64url');
  const compromisedAt='2026-01-01T00:00:00Z';
  const f=await integration({PROOF_RETIRED_PUBLIC_KEYS:retired,PROOF_COMPROMISED_PUBLIC_KEYS:JSON.stringify([{publicKey:compromised,compromisedAt}])});
  try{
    let service=await f.start();const {client,accountId}=await f.account(service);
    const document=await client.uploadPdf(f.bytes,'agreement.pdf');
    const request=await create(client,document.id,[signer('one@example.com','First signer'),signer('two@example.com','Second signer',2,'two')]);
    await signFromLink(await emailed(f,'one@example.com','sign'));
    await f.stop(service);service=await f.start();
    await signFromLink(await emailed(f,'two@example.com','sign'));
    const result=await completed(client,request.id);
    const links=await Promise.all(['one@example.com','two@example.com'].map(email=>emailed(f,email,'files')));
    await f.stop(service);await f.start();
    const keysResponse=await fetch(f.config.baseUrl+'/.well-known/esign-proof-keys.json');expect(keysResponse.status).toBe(200);
    const {keys}=ProofKeysSchema.parse(await keysResponse.json());
    expect(keys).toContainEqual(expect.objectContaining({publicKey:retired,status:'retired'}));
    expect(keys).toContainEqual(expect.objectContaining({publicKey:compromised,status:'compromised',compromisedAt}));
    expect(keysResponse.headers.get('cache-control')).toBe('no-store');
    for(const [index,link] of links.entries()){
      const response=await linkCall(link);expect(response.status).toBe(200);
      const view=FilesViewSchema.parse(await response.json());
      expect(view.signerName).toBe(index===0?'First signer':'Second signer');
      expect(Date.parse(view.expiresAt)-Date.parse(view.completedAt)).toBe(LIMITS.filesLinkDays*86400000);
      expect(view.files.map(file=>file.file).sort()).toEqual(['certificate','proof','sealed']);
      const files={} as Record<SignedFile,Uint8Array>;
      for(const file of view.files){
        const reply=await linkCall(link,'GET','/'+file.file);expect(reply.status).toBe(200);
        files[file.file]=new Uint8Array(await reply.arrayBuffer());
        expect(files[file.file].length).toBe(file.size);expect(sha256(files[file.file])).toBe(file.sha256);
        expect(sha256(files[file.file])).toBe(result.hashes[file.file]);
      }
      const proof=ProofSchema.parse(JSON.parse(Buffer.from(files.proof).toString('utf8')));
      const key=keys.find(k=>k.keyId===proof.keyId)!;expect(key).toBeDefined();
      expect(verifyFiles(files,key)).toMatchObject({requestId:request.id,accountId,originalSha256:document.sha256,presentedSha256:document.presentedSha256,completedAt:result.completedAt});
      for(const file of ['sealed','certificate'] as const)expect(()=>verifyFiles({...files,[file]:changed(files[file])},key)).toThrow();
      const modified=Buffer.from(JSON.stringify({...proof,signature:Buffer.alloc(64,1).toString('base64url')}));
      expect(()=>verifyFiles({...files,proof:modified},key)).toThrow();
      expect(()=>verifyFiles(files,{...key,publicKey:Buffer.from(changed(Buffer.from(key.publicKey,'base64url'))).toString('base64url')})).toThrow();
      expect((await linkCall(link,'GET','/original')).status).not.toBe(200);
      if(index===0){
        const dir=await mkdtemp(join(tmpdir(),'esign-proof-'));
        try{
          const paths=['sealed.pdf','certificate.pdf','proof.json','keys.json'].map(name=>join(dir,name));
          await Promise.all([writeFile(paths[0]!,files.sealed),writeFile(paths[1]!,files.certificate),writeFile(paths[2]!,files.proof),writeFile(paths[3]!,JSON.stringify({keys}))]);
          await operator(f,'verify',...paths);
          await writeFile(paths[0]!,changed(files.sealed));
          await expect(operator(f,'verify',...paths)).rejects.toBeDefined();
        }finally{await rm(dir,{recursive:true,force:true});}
      }
    }
  }finally{await f.close();}
},45_000);
