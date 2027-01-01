import { expect,test } from 'vitest';
import { EsignError } from '../../contract/index.js';
import { fixture,id,token,fileDownload } from './fixture.js';

test('a link revoked before its first file piece is returned receives a complete JSON error',async()=>{
  const f=await fixture();
  const path='/link/sign/'+id+'/document';
  const headers={authorization:'Bearer '+token};
  try{
    f.signing.readSigningDocument.mockResolvedValueOnce({
      size:3,pieces:{async *[Symbol.asyncIterator](){throw new EsignError('link_invalid');}},
    });
    const response=await f.call(path,{headers});
    expect(response.status).toBe(404);
    expect((await response.json()).error.code).toBe('link_invalid');
    f.signing.readSigningDocument.mockResolvedValueOnce(fileDownload(Uint8Array.of(1,2,3)));
    expect(new Uint8Array(await (await f.call(path,{headers})).arrayBuffer())).toEqual(Uint8Array.of(1,2,3));
  }finally{await f.close();}
});
