import { expect,test } from 'vitest';
import { databaseUrl } from './database.js';
import { accounts,asAccount,catalogueFixture,requestId,jobId,failedId } from './access-catalogue-fixture.js';

const cases={
  insert_account:'operator account provisioning',
  find_key:'pre-account authentication by key hash',
  find_office_code:'pre-account office link by code hash',
  find_office_token:'pre-account office session by token hash',
  find_members:'pre-account sign-in by address',
  find_sign_in_code:'pre-account sign-in by code hash',
  find_sign_in:'pre-account sign-in by cookie hash',
  find_passkey:'pre-account sign-in by device',
  find_account:'pre-account link routing by exact request ID',
  expired:'cross-account expiry worker',
  reminders_due:'cross-account reminder worker',
  idle_batches:'cross-account batch worker',
  running_batches:'cross-account stop of every batch in a restored service',
  batch_standing:'account-bound check of the key and person behind a batch',
  close_account:'account-bound closure',
  reopen_account:'account-bound closure',
  plan_erase:'account-bound closure',
  settle_closure:'account-bound closure',
  count_cancelled:'account-bound closure',
  closures_to_do:'cross-account worker for closed accounts',
  erase_step:'one step of an erase whose time has come',
  begin_service:'start of the service, with or without sending',
  claim_jobs:'cross-account job worker',
  lock_failed_finalise:'account-bound failure recovery',
  extend_claim:'current worker claim only',
  release_owned_claim:'current worker claim only',
  complete_owned_claim:'current worker claim only',
  fail_owned_claim:'current worker claim only',
  live_links:'operator link replacement',
  retry_failed_jobs:'operator retry',
  clean_up:'system retention',
  rate:'system rate counters',
};

test.skipIf(!databaseUrl)('catalogue functions have explicit account or trusted operator/worker cases',async()=>{
  const f=await catalogueFixture();const {sql,admin}=f;
  const [a,b]=accounts;
  const result=async(query:string,values:unknown[]=[])=> (await sql.query(query,values)).rows;
  try{
    // Nothing is closed without an account, a product never is, and nothing that is open can be erased.
    expect((await result("SELECT esign.close_account('cancel','x') AS value"))[0].value).toBe('missing');
    for(const a of accounts)await asAccount(sql,a,async()=>{
      for(const [call,value] of [["close_account('cancel','x')",'product'],["plan_erase('x','operator',0,true)",'open'],['reopen_account(true)',null],[`erase_step('${a}')`,false],['begin_service(true)',0]] as const)
        expect((await result(`SELECT esign.${call} AS value`))[0].value,call).toBe(value);
    });
    const available=await result("SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='esign' AND has_function_privilege(current_user,p.oid,'EXECUTE') ORDER BY p.proname");
    expect(available.map(r=>r.proname)).toEqual(Object.keys(cases).sort());
    // Global calls are used only after trusted worker/operator code or to determine authentication/routing.
    for(const account of accounts){
      expect((await result('SELECT esign.find_key($1) AS value',[account+'-hash']))[0].value.accountId).toBe(account);
      expect((await result('SELECT esign.find_account($1) AS value',[requestId(account)]))[0].value).toBe(account);
    }
    for(const account of accounts)for(const kind of ['code','token']){
      const found=(await result(`SELECT esign.find_office_${kind}($1) AS value`,[account+'-'+kind]))[0].value;
      expect(found.session.accountId).toBe(account);
      expect(Object.keys(found).sort()).toEqual(['closed','key','member','session','signIn']);
      expect((await result(`SELECT esign.find_office_${kind==='code'?'token':'code'}($1) AS value`,[account+'-'+kind]))[0].value).toBeNull();
    }
    // Only where to look. Nothing of a person, a code or a device leaves the account this way.
    expect(await result('SELECT * FROM esign.find_members($1)',['shared@example.com'])).toEqual(accounts.map(account=>({account_id:account,id:account+'-member'})));
    for(const account of accounts)for(const [name,value,id] of [['find_sign_in_code','-new-hash','-new-code'],['find_sign_in','-new-token','-new-sign-in'],['find_passkey','-credential','-passkey']] as const){
      expect(await result(`SELECT * FROM esign.${name}($1)`,[account+value]),name).toEqual([{account_id:account,id:account+id}]);
      expect(await result(`SELECT * FROM esign.${name}('absent')`),name).toEqual([]);
    }
    expect(await result("SELECT * FROM esign.find_members('absent')")).toEqual([]);
    expect((await result("SELECT esign.find_key('absent') AS value"))[0].value).toBeNull();
    expect((await result("SELECT esign.find_account('absent') AS value"))[0].value).toBeNull();
    await result('SELECT esign.insert_account($1,$2)',['operator-created',{id:'operator-created',accountId:'operator-created'}]);
    await asAccount(sql,a,async()=>{
      expect((await result('SELECT * FROM esign.accounts WHERE id=$1',['operator-created']))).toEqual([]);
      expect((await result('SELECT esign.lock_failed_finalise($1,$2) AS allowed',[a,requestId(a)]))[0].allowed).toBe(true);
      expect((await result('SELECT esign.lock_failed_finalise($1,$2) AS allowed',[b,requestId(b)]))[0].allowed).toBe(false);
    });
    await asAccount(sql,b,async()=>{
      expect((await result('SELECT esign.lock_failed_finalise($1,$2) AS allowed',[b,requestId(b)]))[0].allowed).toBe(true);
      expect((await result('SELECT esign.lock_failed_finalise($1,$2) AS allowed',[a,requestId(a)]))[0].allowed).toBe(false);
    });
    expect((await result('SELECT * FROM esign.expired($1,100)',[new Date().toISOString()])).map(r=>r.request_id).sort()).toEqual(accounts.map(x=>x+'-expired').sort());
    expect(await result('SELECT * FROM esign.idle_batches(100)')).toEqual(accounts.map(x=>({account_id:x,batch_id:x+'-batch'})));
    expect(await result('SELECT * FROM esign.running_batches(100)')).toEqual(accounts.map(x=>({account_id:x,batch_id:x+'-batch'})));
    // Only whether they still count, and only for a batch of the account itself.
    await asAccount(sql,a,async()=>{
      expect((await result('SELECT esign.batch_standing($1) AS value',[a+'-batch']))[0].value).toEqual({key:null,member:{removedAt:null}});
      await result("UPDATE esign.batches SET data=jsonb_set(data,'{confirmed,person,id}',to_jsonb($2::text)) WHERE id=$1",[a+'-batch',b+'-member']);
      expect((await result('SELECT esign.batch_standing($1) AS value',[a+'-batch']))[0].value).toEqual({key:null,member:null});
      expect((await result('SELECT esign.batch_standing($1) AS value',[b+'-batch']))[0].value).toBeNull();
    });
    // Only where to look. Nothing of the request itself leaves the account this way.
    expect((await result('SELECT * FROM esign.reminders_due($1,100)',[new Date().toISOString()])).sort((x,y)=>x.request_id<y.request_id?-1:1)).toEqual(accounts.map(x=>({account_id:x,request_id:x+'-expired'})));
    expect((await result('SELECT * FROM esign.live_links($1)',[new Date().toISOString()])).map(r=>r.request_id).sort()).toEqual(accounts.flatMap(account=>[requestId(account),account+'-outcome']).sort());
    const claimed=await result("SELECT * FROM esign.claim_jobs(10,60,ARRAY['invite_signer'])");
    expect(claimed.map(r=>r.id).sort()).toEqual(accounts.map(jobId).sort());
    for(const claim of claimed){
      const id=claim.id;
      let attempt=claim.attempt;
      expect((await result('SELECT esign.release_owned_claim($1,$2,true) AS ok',[id,attempt+1]))[0].ok).toBe(false);
      if(id===jobId(a)){
        expect((await result('SELECT esign.release_owned_claim($1,$2,true) AS ok',[id,attempt]))[0].ok).toBe(true);
        const renewed=await result("SELECT * FROM esign.claim_jobs(10,60,ARRAY['invite_signer'])");
        expect(renewed.map(r=>r.id)).toEqual([id]);
        expect(renewed[0].attempt).toBeGreaterThan(attempt);
        expect((await result('SELECT esign.release_owned_claim($1,$2,true) AS ok',[id,attempt]))[0].ok).toBe(false);
        attempt=renewed[0].attempt;
      }
      expect((await result('SELECT esign.extend_claim($1,$2,60) AS ok',[id,attempt+1]))[0].ok).toBe(false);
      expect((await result('SELECT esign.extend_claim($1,$2,60) AS ok',[id,attempt]))[0].ok).toBe(true);
      expect((await result('SELECT esign.complete_owned_claim($1,$2) AS ok',[id,attempt+1]))[0].ok).toBe(false);
      expect((await result("SELECT esign.fail_owned_claim($1,$2,'test',5) AS ok",[id,attempt+1]))[0].ok).toBe(false);
      if(id===jobId(a))expect((await result('SELECT esign.complete_owned_claim($1,$2) AS ok',[id,attempt]))[0].ok).toBe(true);
      else expect((await result("SELECT esign.fail_owned_claim($1,$2,'test',5) AS ok",[id,attempt]))[0].ok).toBe(true);
    }
    expect((await admin.query('SELECT id FROM esign.jobs ORDER BY id')).rows.map(r=>r.id)).toEqual([failedId(a),failedId(b),jobId(b)].sort());
    expect((await result('SELECT esign.retry_failed_jobs() AS total'))[0].total).toBe(2);
    expect((await admin.query('SELECT count(*)::int AS total FROM esign.jobs WHERE failed')).rows[0].total).toBe(0);
    await result('SELECT esign.clean_up(now())');
    expect((await admin.query('SELECT id FROM esign.rate_limits ORDER BY id')).rows).toEqual([{id:'live'}]);
    expect((await admin.query('SELECT id FROM esign.office_sessions ORDER BY id')).rows).toEqual(accounts.map(a=>({id:a+'-session'})));
    for(const [table,end] of [['sign_in_codes','-new-code'],['sign_ins','-new-sign-in']])
      expect((await admin.query(`SELECT id FROM esign.${table} ORDER BY id`)).rows,table).toEqual(accounts.map(a=>({id:a+end})));
    for(const [table,id] of [['batches','id'],['batch_rows','batch_id']])
      expect((await admin.query(`SELECT ${id} AS id FROM esign.${table} ORDER BY 1`)).rows,table).toEqual(accounts.flatMap(a=>[{id:a+'-batch'},{id:a+'-new-batch'}]));
    expect((await admin.query('SELECT count(*)::int AS total FROM esign.members')).rows[0].total).toBe(4);
    expect((await admin.query('SELECT id FROM esign.idempotency ORDER BY account_id')).rows).toEqual([{id:'live'},{id:'live'}]);
    expect((await admin.query('SELECT count(*)::int AS total FROM esign.email_allowances')).rows[0].total).toBe(2);
    expect((await result("SELECT esign.rate('first',1,60,now()) AS allowed"))[0].allowed).toBe(true);
    expect((await result("SELECT esign.rate('first',1,60,now()) AS allowed"))[0].allowed).toBe(false);
    expect((await result("SELECT esign.rate('second',1,60,now()) AS allowed"))[0].allowed).toBe(true);
  }finally{await f.close();}
},30_000);
