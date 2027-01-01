import { expect, test } from 'vitest';
import { EsignError, ProofKeysSchema } from '../../contract/index.js';
import { rateAddress } from '../index.js';
import { fixture,id,token } from './fixture.js';

test('new link routes and proof files use their contract',async()=>{
  const f=await fixture();
  const headers={authorization:'Bearer '+token};
  try{
    expect((await f.call('/link/sign/'+id+'/document',{method:'HEAD',headers})).status).toBe(404);
    expect(f.signing.readSigningDocument).not.toHaveBeenCalled();
    expect((await f.call('/link/place/'+id+'/keep',{method:'POST',headers})).status).toBe(200);
    expect(f.signing.keepPlacement).toHaveBeenCalledWith(id,token);
    expect((await f.call('/link/files/'+id,{headers})).status).toBe(200);
    const proof=await f.call('/link/files/'+id+'/proof',{headers});
    expect(proof.status).toBe(200);
    expect(proof.headers.get('content-type')).toContain('application/json');
    expect(proof.headers.get('content-length')).toBe('2');
    expect(await proof.text()).toBe('{}');
    expect((await f.call('/link/files/'+id+'/original',{headers})).status).toBe(400);
    expect(ProofKeysSchema.parse(await (await f.call('/.well-known/esign-proof-keys.json')).json()).keys).toHaveLength(1);
    f.signing.openFiles.mockRejectedValueOnce(new EsignError('unavailable'));
    expect((await f.call('/link/files/'+id,{headers})).headers.get('retry-after')).toBe('5');
    f.signing.openFiles.mockRejectedValueOnce(new EsignError('email_limit'));
    expect((await f.call('/link/files/'+id,{headers})).headers.get('retry-after')).toBe('60');
  }finally{await f.close();}
});

test('rotate defaults to overlap and accepts explicit revocation',async()=>{
  const f=await fixture();
  try{
    const endpoint='whe_'+'a'.repeat(26);
    const path='/v1/webhook-endpoints/'+endpoint+'/rotate-secret';
    expect((await f.call(path,{method:'POST'})).status).toBe(200);
    expect(f.rotateSecret.mock.calls[0]?.[2]).toEqual({revokePrevious:false});
    expect((await f.call(path,{method:'POST',headers:{'content-type':'application/json'},body:'{"revokePrevious":true}'})).status).toBe(200);
    expect(f.rotateSecret.mock.calls[1]?.[2]).toEqual({revokePrevious:true});
  }finally{await f.close();}
});

test('IPv6 rate limits cover a canonical /64 and mapped IPv4',()=>{
  expect(rateAddress('2001:db8:1:2::a')).toBe(rateAddress('2001:0db8:0001:0002:ffff::a'));
  expect(rateAddress('2001:db8:1:3::a')).not.toBe(rateAddress('2001:db8:1:2::a'));
  expect(rateAddress('::ffff:127.0.0.1')).toBe('127.0.0.1');
});
