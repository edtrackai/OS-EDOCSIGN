import { expect,test } from 'vitest';
import { database,databaseUrl } from '../../store/__tests__/database.js';

test.skipIf(!databaseUrl)('a superseded upload cannot complete or abandon the new reservation',async()=>{
  const db=await database();
  try{
    const tx=<T>(work:(tx:import('../../contract/index.js').AccountTx)=>Promise<T>)=>db.store.forAccount('account',work);
    const start='2026-01-01T00:00:00Z', later='2026-01-01T00:11:00Z';
    expect(await tx(t=>t.beginIdempotent('http:upload','body',start,'old'))).toBeNull();
    expect(await tx(t=>t.beginIdempotent('http:upload','body',start,'new'))).not.toBeNull();
    expect(await tx(t=>t.beginIdempotent('http:upload','body',later,'new'))).toBeNull();
    await expect(tx(t=>t.finishIdempotent('http:upload',{status:201,body:{id:'old'}},'old'))).rejects.toMatchObject({code:'idempotency_in_progress'});
    await tx(t=>t.abandonIdempotent('http:upload','old'));
    expect(await tx(t=>t.beginIdempotent('http:upload','body',later,'third'))).not.toBeNull();
    await tx(t=>t.finishIdempotent('http:upload',{status:201,body:{id:'new'}},'new'));
    await tx(t=>t.abandonIdempotent('http:upload','new'));
    expect(await tx(t=>t.beginIdempotent('http:upload','body',later,'third'))).toMatchObject({response:{status:201,body:{id:'new'}}});
  }finally{await db.close();}
});
