import {createHash,generateKeyPairSync,sign} from 'node:crypto';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {verifyFiles} from '../verify.js';

it('offline verification checks both hashes and the exact Ed25519 payload',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'esign-verify-'));
  try{
    const {privateKey,publicKey}=generateKeyPairSync('ed25519');
    const raw=publicKey.export({type:'spki',format:'der'}).subarray(-32);
    const hash=(v:string|Buffer)=>createHash('sha256').update(v).digest('hex');
    const payload=Buffer.from(JSON.stringify({version:1,requestId:'req_'+'a'.repeat(26),accountId:'acc_'+'a'.repeat(26),originalSha256:hash('original'),presentedSha256:hash('presented'),sealedSha256:hash('sealed'),certificateSha256:hash('certificate'),completedAt:'2026-01-01T00:00:00Z'}));
    const paths=['sealed.pdf','certificate.pdf','proof.json','keys.json'].map(name=>join(dir,name)) as [string,string,string,string];
    await Promise.all([writeFile(paths[0],'sealed'),writeFile(paths[1],'certificate'),writeFile(paths[2],JSON.stringify({algorithm:'Ed25519',keyId:hash(raw).slice(0,16),payload:payload.toString('base64url'),signature:sign(null,payload,privateKey).toString('base64url')})),writeFile(paths[3],JSON.stringify({keys:[{algorithm:'Ed25519',keyId:hash(raw).slice(0,16),publicKey:raw.toString('base64url'),status:'active'}]}))]);
    expect(await verifyFiles(...paths)).toEqual({status:'verified'});
    await writeFile(paths[1],'different');
    expect(await verifyFiles(...paths)).toEqual({status:'invalid'});
  }finally{await rm(dir,{recursive:true,force:true});}
});

it('compromised keys cannot establish trust even for proofs dated before compromise',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'esign-compromised-'));
  try{
    const {privateKey,publicKey}=generateKeyPairSync('ed25519');
    const raw=publicKey.export({type:'spki',format:'der'}).subarray(-32);
    const hash=(v:string|Buffer)=>createHash('sha256').update(v).digest('hex');
    const payload=Buffer.from(JSON.stringify({version:1,requestId:'req_'+'a'.repeat(26),accountId:'acc_'+'a'.repeat(26),originalSha256:hash('original'),presentedSha256:hash('presented'),sealedSha256:hash('sealed'),certificateSha256:hash('certificate'),completedAt:'2025-01-01T00:00:00Z'}));
    const keyId=hash(raw).slice(0,16),compromisedAt='2026-01-01T00:00:00Z';
    const paths=['sealed.pdf','certificate.pdf','proof.json','keys.json'].map(name=>join(dir,name)) as [string,string,string,string];
    await Promise.all([writeFile(paths[0],'sealed'),writeFile(paths[1],'certificate'),writeFile(paths[2],JSON.stringify({algorithm:'Ed25519',keyId,payload:payload.toString('base64url'),signature:sign(null,payload,privateKey).toString('base64url')})),writeFile(paths[3],JSON.stringify({keys:[{algorithm:'Ed25519',keyId,publicKey:raw.toString('base64url'),status:'compromised',compromisedAt}]}))]);
    expect(await verifyFiles(...paths)).toEqual({status:'compromised',compromisedAt});
    const {execFile}=await import('node:child_process');
    const {promisify}=await import('node:util');
    const run=promisify(execFile);
    const expected=expect.objectContaining({code:2,stdout:expect.stringMatching(new RegExp(compromisedAt+'.*time inside the proof cannot be trusted.*Other evidence is needed'))});
    await expect(run(process.execPath,['examples/outside-client/proof.mjs',paths[2],paths[3],paths[0],paths[1]])).rejects.toMatchObject(expected);
    await run('pnpm',['build']);
    await expect(run(process.execPath,['dist/cli/index.js','verify',...paths])).rejects.toMatchObject(expected);
    await writeFile(paths[0],'different');
    expect(await verifyFiles(...paths)).toEqual({status:'invalid'});
  }finally{await rm(dir,{recursive:true,force:true});}
},30000);
