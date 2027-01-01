import {createHash,generateKeyPairSync,sign} from 'node:crypto';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {verifyFiles} from '../verify.js';

it('refuses an unknown declared proof key ID even when the supplied key verifies the signature',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'esign-key-id-'));
  try{
    const {privateKey,publicKey}=generateKeyPairSync('ed25519');
    const raw=publicKey.export({type:'spki',format:'der'}).subarray(-32);
    const other=generateKeyPairSync('ed25519').publicKey.export({type:'spki',format:'der'}).subarray(-32);
    const hash=(v:string|Buffer)=>createHash('sha256').update(v).digest('hex');
    const payload=Buffer.from(JSON.stringify({version:1,requestId:'req_'+'a'.repeat(26),accountId:'acc_'+'a'.repeat(26),originalSha256:hash('original'),presentedSha256:hash('presented'),sealedSha256:hash('sealed'),certificateSha256:hash('certificate'),completedAt:'2026-01-01T00:00:00Z'}));
    const paths=['sealed.pdf','certificate.pdf','proof.json','keys.json'].map(name=>join(dir,name)) as [string,string,string,string];
    const proof={algorithm:'Ed25519',keyId:hash(raw).slice(0,16),payload:payload.toString('base64url'),signature:sign(null,payload,privateKey).toString('base64url')};
    await Promise.all([writeFile(paths[0],'sealed'),writeFile(paths[1],'certificate'),writeFile(paths[2],JSON.stringify(proof)),writeFile(paths[3],JSON.stringify({keys:[{algorithm:'Ed25519',keyId:hash(raw).slice(0,16),publicKey:raw.toString('base64url'),status:'active'}]}))]);
    expect(await verifyFiles(...paths)).toEqual({status:'verified'});
    await writeFile(paths[2],JSON.stringify({...proof,keyId:hash(other).slice(0,16)}));
    expect(await verifyFiles(...paths)).toEqual({status:'invalid'});
    await writeFile(paths[3],JSON.stringify({keys:[{algorithm:'Ed25519',keyId:hash(other).slice(0,16),publicKey:raw.toString('base64url'),status:'active'}]}));
    expect(await verifyFiles(...paths)).toEqual({status:'invalid'});
  }finally{await rm(dir,{recursive:true,force:true});}
});
