import { expect,it } from 'vitest';
import pg from 'pg';
import { databaseUrl } from '../store/__tests__/database.js';
import { integration,until } from './integration-fixture.js';
import { SENDER_CONFIRMATION } from '../contract/index.js';
import { signFromLink,sha256 } from '../../examples/outside-client/client.mjs';

it.skipIf(!databaseUrl)('sent requests reserve space and still complete after the operator lowers the storage allowance',async()=>{
  const f=await integration();
  const admin=new pg.Client({connectionString:f.db.adminUrl});
  try{
    f.config.accountStorageBytes=5.5*1024*1024;
    const service=await f.start(),{client,apiKey}=await f.account(service);
    const doc=await client.uploadPdf(f.bytes,'test.pdf');
    const create=(email:string)=>client.createRequest({
      documentId:doc.id,title:'Test document',senderName:'Sender',
      signers:[{key:'one',name:'Signer',email,order:1}],
      senderConfirmation:{version:SENDER_CONFIRMATION.version,accepted:true,confirmedBy:'Sender'},
    });
    const first=await create('first@example.com'),second=await create('second@example.com');
    await expect(create('third@example.com')).rejects.toMatchObject({status:507,code:'storage_limit'});
    await signFromLink(await until(()=>f.mailbox('first@example.com')));
    await until(async()=> (await client.getRequest(first.id)).status==='completed'?true:undefined);
    const accountId=(await service.keys.authenticate(apiKey))!.accountId;
    await f.stop(service);
    f.config.accountStorageBytes=4096;
    await f.start();
    await admin.connect();
    const {rows}=await admin.query('SELECT sum(octet_length(bytes)) AS used FROM esign.blobs WHERE account_id=$1',[accountId]);
    expect(Number(rows[0].used)).toBeGreaterThan(f.config.accountStorageBytes);
    await expect(client.uploadPdf(f.bytes,'blocked.pdf')).rejects.toMatchObject({status:507,code:'storage_limit'});
    await expect(create('blocked@example.com')).rejects.toMatchObject({status:507,code:'storage_limit'});
    await signFromLink(await until(()=>f.mailbox('second@example.com')));
    const completed=await until(async()=>{const current=await client.getRequest(second.id);return current.status==='completed'?current:undefined;});
    expect(sha256(await client.download(second.id,'sealed'))).toBe(completed.hashes.sealed);
  }finally{await admin.end();await f.close();}
},45_000);
