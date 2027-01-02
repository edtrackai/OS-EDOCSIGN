import {expect,it} from 'vitest';
import pg from 'pg';
import {database,databaseUrl} from './database.js';

it.skipIf(!databaseUrl)('uses indexes for the principal account and system queries',async()=>{
  const db=await database();
  const admin=new pg.Client({connectionString:db.adminUrl});
  await admin.connect();
  try {
    await admin.query(`
      INSERT INTO esign.keys SELECT 'a'||i%100, 'k'||i, jsonb_build_object('keyHash','hash'||i) FROM generate_series(1,10000) i;
      INSERT INTO esign.requests SELECT 'a'||i%100, 'r'||i, jsonb_build_object('request',jsonb_build_object(
        'status',CASE WHEN i%7=0 THEN 'in_progress' ELSE 'completed' END,
        'createdAt',to_char(timestamp '2026-01-01'+i*interval '1 second','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'expiresAt',to_char(timestamp '2026-01-01'+i*interval '1 second','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))) || CASE WHEN i%7=0 THEN jsonb_build_object('remindAt',to_char(timestamp '2026-01-01'+i*interval '1 second','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) ELSE '{}' END FROM generate_series(1,10000) i;
      INSERT INTO esign.evidence(account_id,id,request_id,data) SELECT account_id,'e'||id,id,'{}' FROM esign.requests;
      INSERT INTO esign.jobs(account_id,id,data,due) SELECT 'a'||i%100,'j'||i,'{"kind":"finalise_request"}',timestamp '2026-01-01'+i*interval '1 second' FROM generate_series(1,10000) i;
      ANALYZE esign.keys; ANALYZE esign.requests; ANALYZE esign.evidence; ANALYZE esign.jobs;
    `);
    const explain=async(client:pg.Client,sql:string,index:string)=>{
      const result=await client.query('EXPLAIN '+sql);
      expect(result.rows.map(row=>row['QUERY PLAN']).join('\n')).toContain(index);
    };
    await explain(admin,"SELECT data FROM esign.keys WHERE data->>'keyHash'='hash123' LIMIT 1",'keys_hash_idx');
    await explain(admin,"SELECT account_id FROM esign.requests WHERE id='r123' LIMIT 1",'requests_id_idx');
    await explain(admin,"SELECT account_id,id FROM esign.requests WHERE data->'request'->>'status'='in_progress' AND data->'request'->>'expiresAt'<='2026-01-01T00:00:30.000Z' ORDER BY data->'request'->>'expiresAt' LIMIT 10",'requests_expiry_idx');
    await explain(admin,"SELECT account_id,id FROM esign.requests WHERE data->>'remindAt'<='2026-01-01T00:00:30.000Z' ORDER BY data->>'remindAt' LIMIT 10",'requests_reminder_idx');
    await explain(admin,"SELECT j.id FROM esign.jobs j WHERE NOT j.failed AND j.due<='2026-01-01T00:00:30Z' AND (j.lease IS NULL OR j.lease<='2026-01-01T00:00:30Z') ORDER BY j.due,j.id LIMIT 10 FOR UPDATE SKIP LOCKED",'jobs_due_idx');
    await db.sql.query("SELECT set_config('esign.account_id','a23',false)");
    await explain(db.sql,"SELECT data FROM esign.evidence WHERE request_id='r123' ORDER BY seq",'evidence_request_idx');
    await explain(db.sql,"SELECT data FROM esign.requests ORDER BY data->'request'->>'createdAt' DESC,id DESC LIMIT 10",'requests_list_idx');
    await explain(db.sql,"SELECT data FROM esign.requests WHERE data->'request'->>'status'='in_progress' ORDER BY data->'request'->>'createdAt' DESC,id DESC LIMIT 10",'requests_expiry_idx');
  }finally{await admin.end();await db.close();}
});

it.skipIf(!databaseUrl)('finds due reminders next to a large number that one customer already has in the queue',async()=>{
  const db=await database();
  const admin=new pg.Client({connectionString:db.adminUrl});
  await admin.connect();
  try {
    // The planner knows nothing about these rows yet, as right after a rush.
    await admin.query(`
      INSERT INTO esign.requests SELECT 'busy','r'||i,jsonb_build_object('request',jsonb_build_object('status','in_progress'),'remindAt','2026-01-01T00:00:00.000Z') FROM generate_series(1,10000) i;
      INSERT INTO esign.jobs(account_id,id,data,due) SELECT 'busy','j'||i,jsonb_build_object('kind','remind_signer','requestId','r'||i),timestamp '2026-01-01' FROM generate_series(1,10000) i;
      INSERT INTO esign.requests VALUES('other','mine',jsonb_build_object('request',jsonb_build_object('status','in_progress'),'remindAt','2026-01-02T00:00:00.000Z'));
      SET statement_timeout=3000;
    `);
    expect((await admin.query("SELECT * FROM esign.reminders_due('2026-01-03T00:00:00.000Z',100)")).rows).toEqual([{account_id:'other',request_id:'mine'}]);
  }finally{await admin.end();await db.close();}
},60_000);
