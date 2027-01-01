import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {expect,it,vi} from 'vitest';
import {databaseUrl} from '../../store/__tests__/database.js';
import {fixture,origin} from '../../lifecycle/__tests__/fixture.js';

const loader='data:text/javascript,'+encodeURIComponent(`
  import {registerHooks} from 'node:module';
  registerHooks({resolve(specifier,context,next){
    try{return next(specifier,context);}
    catch(error){if(specifier.startsWith('.')&&specifier.endsWith('.js'))return next(specifier.replace(/\\.js$/,'.ts'),context);throw error;}
  }});
`);
it.skipIf(!databaseUrl)('CLI refuses outstanding notices and warns before override confirmation',async()=>{
  const f=await fixture();
  try{
    const r=await f.create([1]);await f.invite();await f.service.voidRequest(f.caller,r.id,'Cancelled',origin);
    function command(override:boolean){
      const child=spawn(process.execPath,['--import',loader,'src/cli/index.ts','delete-request',f.caller.accountId,r.id,'Test',...(override?['--without-notices']:[])],{env:{...process.env,ADMIN_DATABASE_URL:f.db.adminUrl},stdio:['pipe','pipe','pipe']});
      let output='';child.stdout.on('data',chunk=>{output+=chunk;});child.stderr.on('data',chunk=>{output+=chunk;});
      return {child,output:()=>output,done:once(child,'exit')};
    }
    const normal=command(false);
    expect((await normal.done)[0]).toBe(1);
    expect(normal.output()).toContain('1 waiting and 0 failed');
    expect(normal.output()).toContain('retry-failed');
    const override=command(true);
    try{
      await vi.waitFor(()=>expect(override.output()).toContain('Type the record ID'),{timeout:5000});
      expect(override.output().indexOf('Up to 1 person')).toBeLessThan(override.output().indexOf('Type the record ID'));
      override.child.stdin.end(r.id+'\n');
      expect((await override.done)[0]).toBe(0);
    }finally{if(override.child.exitCode===null)override.child.kill('SIGKILL');}
    await expect(f.service.getRequest(f.caller,r.id)).rejects.toMatchObject({code:'not_found'});
  }finally{await f.db.close();}
},15000);
