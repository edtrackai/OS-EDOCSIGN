import { expect,test } from 'vitest';
import { fixture } from './fixture.js';

test('page scripts redirect to immutable compressed content-addressed assets',async()=>{
  const f=await fixture();
  try{
    const first=await f.call('/assets/main.js',{redirect:'manual'});
    expect(first.status).toBe(302);
    const address=first.headers.get('location')!;
    expect(address).toMatch(/^\/assets\/[a-f0-9]{24}\/main\.js$/);
    const compressed=await f.call(address,{headers:{'accept-encoding':'gzip'}});
    expect(compressed.headers.get('content-encoding')).toBe('gzip');
    expect(compressed.headers.get('cache-control')).toContain('immutable');
    expect(compressed.headers.get('vary')).toContain('Accept-Encoding');
    const identity=await f.call(address,{headers:{'accept-encoding':'identity'}});
    expect(identity.headers.get('content-encoding')).toBeNull();
    expect(await compressed.text()).toBe(await identity.text());
    expect((await f.call(address.replace('main.js','routes.js'))).status).toBe(200);
  }finally{await f.close();}
});
