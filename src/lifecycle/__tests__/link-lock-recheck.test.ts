import {expect,it} from 'vitest';
import {databaseUrl} from '../../store/__tests__/database.js';
import {SIGNER_CONSENT_VERSION} from '../../contract/index.js';
import {fixture,origin} from './fixture.js';

it.skipIf(!databaseUrl)('checks the signing link again after waiting for the request lock',async()=>{
  const f=await fixture();
  const original=f.db.store.forAccount.bind(f.db.store);
  let release!:()=>void;
  const hold=new Promise<void>(resolve=>{release=resolve;});
  try{
    const r=await f.create([1]);await f.invite();
    const token=f.token(0),view=await f.open(r.id,token);
    let entered!:()=>void;
    const ready=new Promise<void>(resolve=>{entered=resolve;});
    let pause=true;
    f.db.store.forAccount=(account,work)=>original(account,tx=>work({...tx,async lockRequest(id){
      if(pause&&id===r.id){pause=false;entered();await hold;}
      return tx.lockRequest(id);
    }}));
    const result=f.service.submitSignature(r.id,token,{signature:{method:'typed',typedName:view.signerName},consent:{version:SIGNER_CONSENT_VERSION,accepted:true},documentSha256:view.documentSha256,printedDate:view.printedDate},origin).then(()=>null,error=>error);
    try{
      await Promise.race([ready,result.then(()=>{throw new Error('Submission finished before the lock');})]);
      await f.service.voidRequest(f.caller,r.id,'Cancelled',origin);
    }finally{release();}
    expect(await result).toMatchObject({code:'link_invalid'});
    expect((await f.service.getRequest(f.caller,r.id)).status).toBe('voided');
    expect((await f.service.listEvidence(f.caller,r.id)).some(e=>e.type==='signed')).toBe(false);
  }finally{release();f.db.store.forAccount=original;await f.db.close();}
});
