import {expect,it} from 'vitest';
import {randomBytes} from 'node:crypto';
import {databaseUrl} from '../../store/__tests__/database.js';
import {fixture,origin,collect} from './fixture.js';

it.skipIf(!databaseUrl)('slow sealing leaves connections available and unrelated requests responsive',async()=>{
  const f=await fixture();
  try{
    const r=await f.create([1]);
    await f.invite();
    await f.sign(r.id,f.token(0));
    const otherDoc=await f.service.uploadDocument(f.other,{filename:'other.pdf',bytes:Buffer.from('PDF')});
    let entered!:()=>void,release!:()=>void;
    const started=new Promise<void>(resolve=>{entered=resolve;});
    const hold=new Promise<void>(resolve=>{release=resolve;});
    f.blockSeal(async()=>{entered();await hold;});
    const sealing=f.finalise(r.id);
    await started;
    let timeout:ReturnType<typeof setTimeout>|undefined;
    try{
      const calls=Promise.all([
        ...Array.from({length:30},()=>expect(f.service.openSigning(r.id,randomBytes(32).toString('base64url'),origin)).rejects.toMatchObject({code:'link_invalid'})),
        expect(f.service.voidRequest(f.caller,r.id,'Cancelled',origin)).rejects.toMatchObject({code:'invalid_state'}),
        expect(f.service.getDocument(f.other,otherDoc.id)).resolves.toEqual(otherDoc),
        expect(f.service.readFile(f.caller,r.id,'original').then(collect)).resolves.toEqual(Buffer.from('PDF')),
      ]);
      await Promise.race([calls,new Promise<never>((_,reject)=>{timeout=setTimeout(()=>reject(new Error('Calls waited for sealing')),2000);})]);
    }finally{clearTimeout(timeout);release();await sealing;}
    expect((await f.service.getRequest(f.caller,r.id)).status).toBe('completed');
    await f.finalise(r.id);
    expect((await f.service.listEvidence(f.caller,r.id)).filter(e=>e.type==='completed')).toHaveLength(1);
  }finally{await f.db.close();}
});

it.skipIf(!databaseUrl)('concurrent finalisers commit exactly one set of files and evidence',async()=>{
  const f=await fixture();
  try{
    const r=await f.create([1]);
    await f.invite();
    await f.sign(r.id,f.token(0));
    await Promise.all([f.finalise(r.id),f.finalise(r.id)]);
    expect((await f.service.getRequest(f.caller,r.id)).status).toBe('completed');
    expect((await f.service.listEvidence(f.caller,r.id)).filter(e=>e.type==='completed')).toHaveLength(1);
  }finally{await f.db.close();}
});

it.skipIf(!databaseUrl)('wrong links do not wait for an actively locked request row',async()=>{
  const f=await fixture();
  try{
    const r=await f.create([1]);
    let entered!:()=>void,release!:()=>void;
    const started=new Promise<void>(resolve=>{entered=resolve;});
    const hold=new Promise<void>(resolve=>{release=resolve;});
    const locking=f.db.store.forAccount(f.caller.accountId,async tx=>{
      await tx.lockRequest(r.id);
      entered();
      await hold;
    });
    await started;
    let timeout:ReturnType<typeof setTimeout>|undefined;
    try{
      await Promise.race([
        expect(f.service.openSigning(r.id,'wrong',origin)).rejects.toMatchObject({code:'link_invalid'}),
        new Promise<never>((_,reject)=>{timeout=setTimeout(()=>reject(new Error('Wrong link waited for row lock')),1000);}),
      ]);
    }finally{clearTimeout(timeout);release();await locking;}
  }finally{await f.db.close();}
});
