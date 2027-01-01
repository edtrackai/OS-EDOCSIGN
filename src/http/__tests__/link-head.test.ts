import { expect,test } from 'vitest';
import { LINK_ROUTES } from '../../contract/index.js';
import { fixture,id,token } from './fixture.js';
test('HEAD never dispatches a link handler',async()=>{
  const f=await fixture();
  try{
    for(const route of Object.values(LINK_ROUTES)){
      const path=route.path.replace(':requestId',id).replace(':file','proof');
      expect((await f.call(path,{method:'HEAD',headers:{authorization:'Bearer '+token}})).status).toBe(404);
    }
    expect(f.counters.size).toBe(0);
    for(const mock of Object.values(f.signing))expect(mock).not.toHaveBeenCalled();
  }finally{await f.close();}
});
