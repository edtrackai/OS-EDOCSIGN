import { expect,test } from 'vitest';
import { databaseUrl } from './database.js';
import { accounts,asAccount,catalogueFixture,requestId } from './access-catalogue-fixture.js';
import { SCHEMA_VERSION } from '../index.js';

// The values are fixture-only SQL, selected from this closed set of table names.
const tenantTables={
  accounts:{values:"($1,$2,'{}')"},
  keys:{values:"($1,$2,'{}')"},
  documents:{values:"($1,$2,'{}')"},
  requests:{values:"($1,$2,'{}')"},
  endpoints:{values:"($1,$2,'{}')",update:true,remove:true},
  evidence:{columns:'(account_id,id,request_id,data)',values:"($1,$2,$3,'{}')"},
  jobs:{columns:'(account_id,id,data,due)',values:"($1,$2,'{}',now())"},
  idempotency:{columns:'(account_id,id,data)',values:"($1,$2,'{}')",update:true,remove:true},
  blobs:{values:"($1,$2,decode('01','hex'))"},
  email_allowances:{values:"($1,current_date,$2,1)",update:true},
  office_sessions:{values:"($1,$2,'{}')",update:true},
  customers:{values:"($1,$2,'{}')"},
  templates:{values:"($1,$2,'{}')",update:true},
  looks:{columns:'(account_id,accent_color)',values:"($1,$2)",update:true},
  members:{values:"($1,$2,'{}')",update:true},
  sign_in_codes:{values:"($1,$2,'{}')",update:true},
  sign_ins:{values:"($1,$2,'{}')",update:true},
  passkeys:{values:"($1,$2,'{}')",update:true},
  member_changes:{columns:'(account_id,id,data)',values:"($1,$2,'{}')"},
  batches:{values:"($1,$2,'{}')",update:true},
  batch_rows:{columns:'(account_id,batch_id,row,changed_at)',values:"($1,$2,1,now())",update:true},
  template_versions:{columns:'(account_id,template_id,version,data)',values:"($1,$2,1,'{}')"},
  // The last one, because nothing else can be added to an account that is closed.
  closures:{columns:'(account_id,closed_at,closed_by,requests)',values:"($1,now(),$2,'finish')"},
} satisfies Record<string,{columns?:string;values:string;update?:boolean;remove?:boolean}>;
// Keys and requests also permit updates.
const updates=new Set(['keys','requests','endpoints','idempotency','email_allowances','office_sessions','templates','looks','members','sign_in_codes','sign_ins','passkeys','batches','batch_rows']);
test.skipIf(!databaseUrl)('every catalogue table has a real tenant or operator privilege case',async()=>{
  const f=await catalogueFixture();
  try{
    const rows=(await f.admin.query("SELECT tablename FROM pg_tables WHERE schemaname='esign' ORDER BY tablename")).rows.map(r=>r.tablename);
    expect(rows).toEqual([...Object.keys(tenantTables),'deletions','rate_limits','schema_version'].sort());
    for(const [table,spec] of Object.entries(tenantTables)){
      if(table==='closures')await f.admin.query("INSERT INTO esign.closures(account_id,closed_at,closed_by,requests) SELECT account_id,now(),'operator','finish' FROM esign.accounts");
      for(const [a,b] of [accounts,[accounts[1],accounts[0]]] as const){
        await asAccount(f.sql,a,async()=>{
          const own=await f.sql.query('SELECT DISTINCT account_id FROM esign.'+table);
          expect(own.rows,table).toEqual([{account_id:a}]);
          expect((await f.sql.query('SELECT * FROM esign.'+table+' WHERE account_id=$1',[b])).rowCount,table).toBe(0);
          const privilege=(await f.sql.query("SELECT has_table_privilege(current_user,$1,'UPDATE') AS u,has_table_privilege(current_user,$1,'DELETE') AS d",['esign.'+table])).rows[0];
          expect(privilege,table).toEqual({u:updates.has(table),d:'remove' in spec&&spec.remove===true});
          if(updates.has(table))expect((await f.sql.query('UPDATE esign.'+table+' SET account_id=account_id WHERE account_id=$1',[b])).rowCount).toBe(0);
          if('remove' in spec&&spec.remove)expect((await f.sql.query('DELETE FROM esign.'+table+' WHERE account_id=$1',[b])).rowCount).toBe(0);
          const columns='columns' in spec?spec.columns:'';
          const args=table==='evidence'?[b,'foreign-'+table,requestId(b)]:[b,'foreign-'+table];
          await expect(f.sql.query('INSERT INTO esign.'+table+' '+columns+' VALUES '+spec.values,args),table).rejects.toMatchObject({code:'42501'});
        });
      }
      expect((await f.sql.query('SELECT * FROM esign.'+table)).rowCount,table).toBe(0);
    }
    // An account's name can change, never whose account it is.
    expect((await f.sql.query("SELECT has_column_privilege(current_user,'esign.accounts','data','UPDATE') AS name,has_column_privilege(current_user,'esign.accounts','account_id','UPDATE') AS account,has_column_privilege(current_user,'esign.accounts','id','UPDATE') AS id")).rows[0])
      .toEqual({name:true,account:false,id:false});
    for(const [a,b] of [accounts,[accounts[1],accounts[0]]] as const)
      expect((await asAccount(f.sql,a,()=>f.sql.query('UPDATE esign.accounts SET data=data WHERE account_id=$1',[b]))).rowCount).toBe(0);
    // A version of a template is permanent, also for the service itself and in its own account.
    for(const change of ["UPDATE esign.template_versions SET data=data",'DELETE FROM esign.template_versions','DELETE FROM esign.templates','TRUNCATE esign.template_versions',
      // So is the record of who was added and removed, and nobody disappears from the list of people without a trace.
      'UPDATE esign.member_changes SET data=data','DELETE FROM esign.member_changes','DELETE FROM esign.batches','DELETE FROM esign.batch_rows','TRUNCATE esign.member_changes',
      // An erase and its date come only from the functions.
      'UPDATE esign.closures SET erase_at=now()','DELETE FROM esign.closures','DELETE FROM esign.accounts','DELETE FROM esign.documents','DELETE FROM esign.members'])
      await asAccount(f.sql,accounts[0],()=>expect(f.sql.query(change),change).rejects.toMatchObject({code:'42501'}));
    for(const table of ['deletions','rate_limits']){
      await asAccount(f.sql,accounts[0],async()=>{
        await expect(f.sql.query('SELECT * FROM esign.'+table)).rejects.toMatchObject({code:'42501'});
      });
    }
    const schema=(await f.sql.query('SELECT version,cursor_key FROM esign.schema_version')).rows;
    expect(schema).toEqual([{version:SCHEMA_VERSION,cursor_key:expect.any(String)}]);
    expect(schema[0].cursor_key.length).toBeGreaterThan(64);
    await expect(f.sql.query("UPDATE esign.schema_version SET cursor_key='changed'")).rejects.toMatchObject({code:'42501'});
    expect((await f.sql.query("SELECT has_table_privilege(current_user,'esign.schema_version','UPDATE') AS writable")).rows[0].writable).toBe(false);
  }finally{await f.close();}
},30_000);
