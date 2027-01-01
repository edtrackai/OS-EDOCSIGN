import { expect,it } from 'vitest';
import { databaseUrl } from '../../store/__tests__/database.js';
import { databaseDownload } from './database-download-fixture.js';

it.skipIf(!databaseUrl)('a cancelled placement link cannot start a file stream',async()=>{
  const d=await databaseDownload(1024);
  try{
    const r=await d.create(false);
    const link=new URL((await d.account.client.createPlacementSession(r.id)).url);
    await d.account.client.voidRequest(r.id,'Cancelled');
    const response=await fetch(new URL('/link'+link.pathname+'/document',link.origin),
      {headers:{authorization:'Bearer '+new URLSearchParams(link.hash.slice(1)).get('t')}});
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({error:{code:'link_invalid'}});
  }finally{await d.f.close();}
});
