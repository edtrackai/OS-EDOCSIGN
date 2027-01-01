import {createHash,generateKeyPairSync,sign} from 'node:crypto';
import {expect,it} from 'vitest';

it('the offline example refuses unknown keys and invalid signatures for a trusted key ID',async()=>{
  const {verifyProof}=await import(new URL('../../../examples/outside-client/proof.mjs',import.meta.url).href);
  const trusted=generateKeyPairSync('ed25519'),unknown=generateKeyPairSync('ed25519');
  const raw=trusted.publicKey.export({type:'spki',format:'der'}).subarray(-32);
  const other=unknown.publicKey.export({type:'spki',format:'der'}).subarray(-32);
  const hash=(v:string|Buffer)=>createHash('sha256').update(v).digest('hex');
  const payload=Buffer.from(JSON.stringify({version:1,requestId:'req_'+'a'.repeat(26),accountId:'acc_'+'a'.repeat(26),originalSha256:hash('original'),presentedSha256:hash('presented'),sealedSha256:hash('sealed'),certificateSha256:hash('certificate'),completedAt:'2026-01-01T00:00:00Z'}));
  const proof={algorithm:'Ed25519',keyId:hash(raw).slice(0,16),payload:payload.toString('base64url'),signature:sign(null,payload,trusted.privateKey).toString('base64url')};
  const keys={keys:[{algorithm:'Ed25519',keyId:proof.keyId,publicKey:raw.toString('base64url'),status:'active'}]};
  expect(verifyProof(proof,keys)).toEqual({record:JSON.parse(payload.toString('utf8')),status:'verified'});
  expect(()=>verifyProof({...proof,signature:sign(null,payload,unknown.privateKey).toString('base64url')},keys)).toThrow('Invalid proof signature');
  expect(()=>verifyProof({...proof,keyId:hash(other).slice(0,16)},keys)).toThrow('Unknown or ambiguous proof key');
});

it('refuses signed but incomplete or malformed proof records',async()=>{
  const {verifyProof}=await import(new URL('../../../examples/outside-client/proof.mjs',import.meta.url).href);
  const trusted=generateKeyPairSync('ed25519');
  const raw=trusted.publicKey.export({type:'spki',format:'der'}).subarray(-32);
  const keyId=createHash('sha256').update(raw).digest('hex').slice(0,16);
  const keys={keys:[{algorithm:'Ed25519',keyId,publicKey:raw.toString('base64url'),status:'active'}]};
  const record={version:1,requestId:'req_'+'a'.repeat(26),accountId:'acc_'+'a'.repeat(26),originalSha256:'a'.repeat(64),presentedSha256:'b'.repeat(64),sealedSha256:'c'.repeat(64),certificateSha256:'d'.repeat(64),completedAt:'2026-01-01T00:00:00Z'};
  function signed(value:unknown){
    const payload=Buffer.from(JSON.stringify(value));
    return {algorithm:'Ed25519',keyId,payload:payload.toString('base64url'),signature:sign(null,payload,trusted.privateKey).toString('base64url')};
  }
  expect(verifyProof(signed(record),keys).record).toEqual(record);
  for(const field of Object.keys(record) as (keyof typeof record)[]){
    const missing:Partial<typeof record>={...record};
    delete missing[field];
    expect(()=>verifyProof(signed(missing),keys),field).toThrow();
    expect(()=>verifyProof(signed({...record,[field]:null}),keys),field).toThrow();
  }
  for(const malformed of [{...record,version:2},{...record,extra:true},{...record,completedAt:'2026-02-30T00:00:00Z'},{...record,requestId:'acc_'+'a'.repeat(26)},{...record,originalSha256:'A'.repeat(64)}]){
    expect(()=>verifyProof(signed(malformed),keys)).toThrow();
  }
});
