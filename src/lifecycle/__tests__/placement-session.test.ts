import {expect,it} from 'vitest';
import {databaseUrl} from '../../store/__tests__/database.js';
import {fixture} from './fixture.js';
import {PlacementViewSchema} from '../../contract/index.js';

it.skipIf(!databaseUrl)('placement view is minimal, refreshes idle time and honours maximum lifetime',async()=>{
  const f=await fixture();
  try{
    const draft=await f.create([1],false);
    const session=await f.service.createPlacementSession(f.caller,draft.id);
    const t=new URLSearchParams(new URL(session.url).hash.slice(1)).get('t')!;
    const opened=await f.service.openPlacement(draft.id,t);
    expect(opened).toEqual(PlacementViewSchema.parse(opened));
    expect(opened.signers[0]).not.toHaveProperty('email');
    const changed=await f.service.savePlacement(draft.id,t,{revision:0,placement:{mode:'signature_page'}});
    expect(changed).toEqual(PlacementViewSchema.parse(changed));
    expect((await f.service.listEvidence(f.caller,draft.id)).find(e=>e.type==='placement_changed')).toMatchObject({apiKeyId:null,reason:'Placement link'});
    for(let i=0;i<23;i++){f.advance(30*60000);await f.service.keepPlacement(draft.id,t);}
    f.advance(30*60000);
    await expect(f.service.keepPlacement(draft.id,t)).rejects.toMatchObject({code:'link_invalid'});
  }finally{await f.db.close();}
});
