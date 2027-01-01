import {expect,it} from 'vitest';
import {database,databaseUrl} from './database.js';
import type {EmailAccountTx} from '../index.js';

it.skipIf(!databaseUrl)('case-folded recipient counts are transactional and do not cross accounts',async()=>{
  const db=await database();
  try{
    const date='2026-01-01T12:00:00Z';
    const reserve=(account:string,emails:string[],limit=1000)=>db.store.forAccount(account,tx=>(tx as EmailAccountTx).reserveEmails(emails,date,limit));
    await reserve('a',Array(19).fill('signer@example.com'));
    const results=await Promise.allSettled([reserve('a',['Signer@example.com']),reserve('a',['SIGNER@example.com'])]);
    expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);
    expect(results.find(r=>r.status==='rejected')).toMatchObject({reason:{code:'email_limit'}});
    await expect(reserve('b',['signer@example.com'])).resolves.toBeUndefined();
    await expect(reserve('a',['other@example.com'],20)).rejects.toMatchObject({code:'email_limit'});
    await expect(reserve('a',['other@example.com'],21)).resolves.toBeUndefined();
  }finally{await db.close();}
});
