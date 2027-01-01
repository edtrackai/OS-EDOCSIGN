import {expect,it} from 'vitest';
import {databaseUrl} from '../../store/__tests__/database.js';
import {fixture,collect} from './fixture.js';

it.skipIf(!databaseUrl)('an upgraded sealer can replace an uncommitted output',async()=>{
  const f=await fixture();
  try{
    const r=await f.create([1]);
    await f.invite();
    await f.sign(r.id,f.token(0));
    f.failBlob('.certificate');
    await expect(f.finalise(r.id)).rejects.toThrow();
    await expect(f.service.readFile(f.caller,r.id,'sealed')).rejects.toMatchObject({code:'not_ready'});
    f.upgradeSeal();
    await f.finalise(r.id);
    const result=await f.service.getRequest(f.caller,r.id);
    expect(result.status).toBe('completed');
    const bytes=await collect(await f.service.readFile(f.caller,r.id,'sealed'));
    expect(JSON.parse(Buffer.from(bytes).toString()).sealVersion).toBe(1);
    expect(f.failures).toContainEqual({requestId:r.id,kind:'finalise_request',code:'internal_error',error:expect.any(Error)});
  }finally{await f.db.close();}
});
