import { expect,it } from 'vitest';
import { CreateSignatureRequestSchema, SENDER_CONFIRMATION } from '../../contract/index.js';
import { databaseUrl } from '../../store/__tests__/database.js';
import { fixture,origin } from './fixture.js';

it.skipIf(!databaseUrl)('retries the same invitation, replaces links on resend and expires requests',async()=>{
  const f=await fixture();
  try{
    const r=await f.create([1,2]);
    const [job]=await f.claim();
    f.failMail();
    await expect(f.service.runInviteSigner(job!)).rejects.toMatchObject({code:'unavailable'});
    await f.service.runInviteSigner(job!);
    expect(f.messages[0]).toEqual(f.messages[1]);
    expect(f.messages[0]?.html).toContain('&lt;&amp;&gt;');
    f.advance(60000);
    await f.service.resendRequest(f.caller,r.id,origin);
    await f.invite();
    await expect(f.sign(r.id,f.token(0))).rejects.toMatchObject({code:'link_invalid'});
    await f.service.openSigning(r.id,f.token(2),origin);
    f.advance(15*86400000);
    await expect(f.sign(r.id,f.token(2))).rejects.toMatchObject({code:'link_invalid'});
    expect(await f.service.expireDue(10)).toBe(1);
    expect((await f.service.getRequest(f.caller,r.id)).status).toBe('expired');
  }finally{await f.db.close();}
});

it.skipIf(!databaseUrl)('refuses all account-owned methods for foreign records',async()=>{
  const f=await fixture();
  try{
    const r=await f.create([1],false);
    const {service,other,doc}=f;
    const calls=[
      ()=>service.getDocument(other,doc.id),()=>service.getRequest(other,r.id),
      ()=>service.createRequest(other,CreateSignatureRequestSchema.parse({documentId:doc.id,title:'Agreement',senderName:'Sender',signers:[{key:'s',name:'Signer',email:'signer@example.com'}],senderConfirmation:{version:SENDER_CONFIRMATION.version,accepted:true,confirmedBy:'Sender'}}),origin),
      ()=>service.replacePlacement(other,r.id,{mode:'signature_page'}),()=>service.sendRequest(other,r.id,origin),
      ()=>service.resendRequest(other,r.id,origin),()=>service.voidRequest(other,r.id,'Cancel',origin),
      ()=>service.listEvidence(other,r.id),()=>service.readFile(other,r.id,'original'),()=>service.createPlacementSession(other,r.id),
    ];
    for(const call of calls)await expect(call()).rejects.toMatchObject({code:'not_found'});
    expect((await service.listRequests(other,{limit:10})).data).toEqual([]);
    const session=await service.createPlacementSession(f.caller,r.id);
    const token=new URLSearchParams(new URL(session.url).hash.slice(1)).get('t')!;
    await service.openPlacement(r.id,token);
    await service.savePlacement(r.id,token,{revision:0,placement:{mode:'signature_page'}});
    await service.sendRequest(f.caller,r.id,origin);
    await expect(service.openPlacement(r.id,token)).rejects.toMatchObject({code:'link_invalid'});
  }finally{await f.db.close();}
});

it.skipIf(!databaseUrl)('declining ends all live links',async()=>{
  const f=await fixture();
  try{
    const r=await f.create([1,1]);
    await f.invite();
    await f.service.decline(r.id,f.token(0),{reason:'Unable to agree'},origin);
    await expect(f.sign(r.id,f.token(1))).rejects.toMatchObject({code:'link_invalid'});
    expect((await f.service.getRequest(f.caller,r.id)).status).toBe('declined');
    expect((await f.service.listEvidence(f.caller,r.id)).find(e=>e.type==='declined')?.reason).toBe('Unable to agree');
  }finally{await f.db.close();}
});
