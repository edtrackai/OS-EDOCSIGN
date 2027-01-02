import { expect,it } from 'vitest';
import pg from 'pg';
import { databaseUrl } from '../store/__tests__/database.js';
import { integration } from './integration-fixture.js';
import { completed,create,emailed,linkCall,operator,signer } from './round-two-fixture.js';
import { signFromLink } from '../../examples/outside-client/client.mjs';

it.skipIf(!databaseUrl)('operator deletion removes ended request files and personal data but retains a small deletion record',async()=>{
  const f=await integration();const admin=new pg.Client({connectionString:f.db.adminUrl});
  try{
    let service=await f.start();const {client,accountId}=await f.account(service);
    const doc=await client.uploadPdf(f.bytes,'agreement.pdf');
    const request=await create(client,doc.id,[signer('erase@example.com','Erase this name')]);
    await signFromLink(await emailed(f,'erase@example.com','sign'));
    await completed(client,request.id);const link=await emailed(f,'erase@example.com','files');
    await admin.connect();
    const used=async()=>Number((await admin.query('SELECT coalesce(sum(octet_length(bytes)),0) AS used FROM esign.blobs WHERE account_id=$1',[accountId])).rows[0].used);
    const before=await used();expect(before).toBeGreaterThan(0);
    await f.stop(service);await operator(f,'delete-request',accountId,request.id,'Test erasure');service=await f.start();
    await expect(client.getRequest(request.id)).rejects.toMatchObject({status:404});
    expect((await linkCall(link)).status).toBe(404);
    expect(await used()).toBeLessThan(before);
    expect(await used()).toBeGreaterThan(0);
    const tables=(await admin.query("SELECT tablename FROM pg_tables WHERE schemaname='esign'")).rows as {tablename:string}[];
    const rows=[];
    for(const {tablename} of tables){
      const quoted='"'+tablename.replaceAll('"','""')+'"';
      rows.push(...(await admin.query(`SELECT to_jsonb(t) AS row FROM esign.${quoted} t`)).rows.map(row=>row.row));
    }
    const serialised=JSON.stringify(rows);expect(serialised).not.toContain('Erase this name');expect(serialised).not.toContain('erase@example.com');
    const record=rows.find(row=>JSON.stringify(row).includes(request.id));expect(record).toBeDefined();
    expect(JSON.stringify(record).length).toBeLessThan(1024);
    await operator(f,'delete-document',accountId,doc.id,'Test document erasure');
    await expect(client.getDocument(doc.id)).rejects.toMatchObject({status:404});
    expect(await used()).toBe(0);
    // A PDF that a template uses stays, and the operator reads why.
    const kept=await client.uploadPdf(f.bytes,'template.pdf');
    await client.createTemplate({name:'Kept',documentId:kept.id,title:'Kept',roles:[{key:'one',label:'Signer',order:1}]});
    await expect(operator(f,'delete-document',accountId,kept.id,'Test document erasure')).rejects.toThrow('A template uses this PDF.');
    expect((await client.getDocument(kept.id)).id).toBe(kept.id);
  }finally{await admin.end();await f.close();}
},55_000);
