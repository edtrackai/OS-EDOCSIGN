import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { randomBytes } from 'node:crypto';
import { expect, it } from 'vitest';

const run=promisify(execFile);

it('operator commands refuse insecure database addresses before connecting and warn once before connecting for deletion', async()=>{
  await run('pnpm',['build']);
  const password=randomBytes(16).toString('hex');
  // A loopback alias other than localhost exercises the non-exempt transport policy.
  const address='postgres://private-role:'+password+'@127.0.0.2:1/test?sslmode=disable';
  const env={...process.env,DATABASE_URL:address,ADMIN_DATABASE_URL:address,DATABASE_ALLOW_INSECURE:'false'};
  const account='acc_'+'a'.repeat(26),request='req_'+'a'.repeat(26),document='doc_'+'a'.repeat(26);
  for(const args of [
    ['delete-request',account,request,'Test reason'],
    ['delete-document',account,document,'Test reason'],
    ['end-failed',account,request,'Test reason'],
    ['delete-batch',account,'bat_'+'a'.repeat(26),'Test reason'],
    ['reissue-links'],
  ]){
    await expect(run(process.execPath,['dist/cli/index.js',...args],{env,timeout:3000}))
      .rejects.toMatchObject({code:1,stderr:expect.stringContaining('DATABASE_ALLOW_INSECURE')});
  }
  const child=spawn(process.execPath,['dist/cli/index.js','delete-request',account,request,'Test reason'],
    {env:{...env,DATABASE_ALLOW_INSECURE:'true'},stdio:['pipe','pipe','pipe']});
  let output='';
  child.stdout.on('data',chunk=>{output+=chunk;});
  child.stderr.on('data',chunk=>{output+=chunk;});
  child.stdin.end('cancel\n');
  const code=await new Promise<number|null>((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve);});
  expect(code).toBe(1);
  expect(output).toContain('Command failed');
  expect(output).not.toContain('Type the record ID');
  expect(output.match(/WARNING:/g)).toHaveLength(1);
  expect(output).toContain('ADMIN_DATABASE_URL uses an unencrypted remote database connection');
  expect(output).not.toContain(password);
  expect(output).not.toContain('private-role');

  const settings={...env,BASE_URL:'http://localhost:3000',LINK_KEY:randomBytes(32).toString('base64'),
    WEBHOOK_ENCRYPTION_KEY:randomBytes(32).toString('base64'),PROOF_SIGNING_KEY:randomBytes(32).toString('base64'),
    SMTP_HOST:'localhost',SMTP_FROM:'sender@example.com'};
  for(const command of ['serve','retry-failed','migrate']){
    await expect(run(process.execPath,['dist/index.js',command],{env:settings,timeout:3000}))
      .rejects.toMatchObject({code:1,stderr:expect.stringContaining('DATABASE_ALLOW_INSECURE')});
    try{
      await run(process.execPath,['dist/index.js',command],{env:{...settings,DATABASE_ALLOW_INSECURE:'true'},timeout:3000});
      throw new Error('Expected local port to refuse the test connection');
    }catch(error){
      const result=error as {code:number;stderr:string};
      expect(result.code).toBe(1);
      expect(result.stderr.match(/WARNING:/g)).toHaveLength(1);
      expect(result.stderr).not.toContain(password);
      expect(result.stderr).not.toContain('private-role');
    }
  }
},30000);
