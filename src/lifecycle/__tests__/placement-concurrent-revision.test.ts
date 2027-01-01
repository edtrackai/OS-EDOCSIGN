import {expect,it} from 'vitest';
import {databaseUrl} from '../../store/__tests__/database.js';
import {fixture} from './fixture.js';

it.skipIf(!databaseUrl)('only one concurrent save may use the same placement revision',async()=>{
  const f=await fixture();
  const original=f.db.store.forAccount.bind(f.db.store);
  let release!:()=>void;
  const both=new Promise<void>(resolve=>{release=resolve;});
  try{
    const r=await f.create([1],false);
    const session=await f.service.createPlacementSession(f.caller,r.id);
    const token=new URLSearchParams(new URL(session.url).hash.slice(1)).get('t')!;
    const view=await f.service.openPlacement(r.id,token);
    let reads=0;
    f.db.store.forAccount=(account,work)=>original(account,tx=>work({...tx,async getRequest(id){
      const result=await tx.getRequest(id);
      if(id===r.id&&reads<2){if(++reads===2)release();await both;}
      return result;
    }}));
    const results=await Promise.allSettled([1,2].map(()=>f.service.savePlacement(r.id,token,{revision:view.revision,placement:{mode:'signature_page'}})));
    expect(results.filter(result=>result.status==='fulfilled')).toHaveLength(1);
    expect(results.find(result=>result.status==='rejected')).toMatchObject({reason:{code:'placement_changed'}});
    expect((await f.service.openPlacement(r.id,token)).revision).toBe(view.revision+1);
  }finally{release();f.db.store.forAccount=original;await f.db.close();}
});
