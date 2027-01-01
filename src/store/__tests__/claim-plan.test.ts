import {expect,it} from 'vitest';
import pg from 'pg';
import {database,databaseUrl} from './database.js';

interface Plan {
  'Node Type':string;
  'Index Name'?:string;
  'Actual Rows':number;
  'Actual Loops':number;
  'Rows Removed by Filter'?:number;
  Plans?:Plan[];
}

const nodes=(plan:Plan):Plan[]=>[plan,...(plan.Plans??[]).flatMap(nodes)];

it.skipIf(!databaseUrl)('claims by indexed account seeks and ranks only bounded candidates',async()=>{
  const db=await database();
  const admin=new pg.Client({connectionString:db.adminUrl});
  await admin.connect();
  try{
    await admin.query(`
      INSERT INTO esign.jobs(account_id,id,data,due)
      SELECT 'busy','busy-'||i,'{"kind":"invite_signer"}'::jsonb,'2026-01-01T00:00:00Z'::timestamptz
      FROM generate_series(1,2000) i
      UNION ALL SELECT 'small-'||i,'small-'||i,'{"kind":"invite_signer"}'::jsonb,'2026-01-01T00:00:01Z'::timestamptz
      FROM generate_series(1,20) i
      UNION ALL SELECT 'future','future-'||i,'{"kind":"invite_signer"}'::jsonb,'2026-02-01T00:00:00Z'::timestamptz
      FROM generate_series(1,500) i;
      ANALYZE esign.jobs;
    `);
    // SQL security-definer functions conceal their internal plan in EXPLAIN.
    const body:string=(await admin.query("SELECT prosrc FROM pg_proc WHERE oid='esign.claim_jobs(integer,integer,text[])'::regprocedure")).rows[0].prosrc;
    const query=body.replace('statement_timestamp()','$1::timestamptz').replace(/\bl\b/g,'$2::integer').replace(/\bs\b/g,'$3::integer').replace(/\bkinds\b/g,'$4::text[]');
    await admin.query('BEGIN');
    try{
      const result=await admin.query('EXPLAIN (ANALYZE, FORMAT JSON) '+query,['2026-01-01T00:00:02Z',1,60,['invite_signer']]);
      const plan=nodes(result.rows[0]['QUERY PLAN'][0].Plan as Plan);
      expect(plan.find(p=>p['Node Type']==='Recursive Union')?.['Actual Rows']).toBe(22);
      expect(plan.find(p=>p['Node Type']==='WindowAgg')?.['Actual Rows']).toBe(21);
      const indexed=plan.filter(p=>p['Index Name']==='jobs_kind_account_due_idx');
      expect(indexed).toHaveLength(3);
      expect(indexed.every(p=>p['Actual Rows']<=1)).toBe(true);
      expect(plan.some(p=>p['Node Type']==='LockRows'&&p['Actual Loops']===21)).toBe(true);
    }finally{await admin.query('ROLLBACK');}
  }finally{await admin.end();await db.close();}
});
