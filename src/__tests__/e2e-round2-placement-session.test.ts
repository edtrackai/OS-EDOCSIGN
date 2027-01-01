import { expect,it,vi } from 'vitest';
import { LIMITS,PlacementViewSchema } from '../contract/index.js';
import { databaseUrl } from '../store/__tests__/database.js';
import { integration } from './integration-fixture.js';
import { advanceMinutes,create,linkCall,signer } from './round-two-fixture.js';

it.skipIf(!databaseUrl)('placement keepalive survives restart but cannot extend the absolute deadline',async()=>{
  const f=await integration();vi.useFakeTimers({toFake:['Date']});
  try{
    let service=await f.start(false);const {client}=await f.account(service);
    const doc=await client.uploadPdf(f.bytes,'agreement.pdf');
    const request=await create(client,doc.id,[signer('one@example.com')],false);
    const session=await client.createPlacementSession(request.id);const start=Date.now();
    const get=await linkCall(session.url);expect(get.status).toBe(200);const view=PlacementViewSchema.parse(await get.json());
    expect(view.signers[0]).toEqual({id:request.signers[0]?.id,key:'one',name:'Signer',order:1});
    const changed={mode:'fields',fields:[{signer:'one',type:'signature',page:1,x:40,y:50,width:120,height:40}]};
    const saved=await linkCall(session.url,'PUT','',{revision:0,placement:changed});expect(saved.status).toBe(200);
    expect(PlacementViewSchema.parse(await saved.json()).placement.mode).toBe('fields');
    const interval=LIMITS.placementIdleMinutes-1;
    for(let elapsed=interval;elapsed<LIMITS.placementMaxHours*60;elapsed+=interval){
      advanceMinutes(interval);
      if(elapsed===interval){await f.stop(service);service=await f.start(false);}
      const keep=await linkCall(session.url,'POST','/keep');expect(keep.status).toBe(200);
      const renewed=PlacementViewSchema.parse(await keep.json());
      expect(Date.parse(renewed.expiresAt)).toBeLessThanOrEqual(start+LIMITS.placementMaxHours*3600000);
    }
    vi.setSystemTime(start+LIMITS.placementMaxHours*3600000+1);
    expect((await linkCall(session.url,'POST','/keep')).status).toBe(404);
    expect((await client.evidence(request.id)).filter(event=>event.type==='placement_changed')).toHaveLength(1);
  }finally{vi.useRealTimers();await f.close();}
},45_000);
