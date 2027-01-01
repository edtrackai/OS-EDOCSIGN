import {expect,it} from 'vitest';
import {databaseUrl} from '../../store/__tests__/database.js';
import {fixture,collect} from './fixture.js';
import {createHash} from 'node:crypto';

it.skipIf(!databaseUrl)('every signer receives a 90-day link and only the signed files are readable',async()=>{
  const f=await fixture(0,2);
  try{
    const r=await f.create([1,1]);await f.invite();
    await Promise.all([f.sign(r.id,f.token(0)),f.sign(r.id,f.token(1))]);
    await f.finalise(r.id);
    const jobs=await f.db.store.system.claimJobs(10,60,['notify_outcome']);
    for(const j of jobs)if(j.job.kind==='notify_outcome')await f.service.runNotifyOutcome(j.job);
    expect(jobs).toHaveLength(2);
    for(const message of f.messages.slice(-2)){
      expect(message.text).toContain('Sealed PDF SHA-256:');
      expect(message.text).toContain('Certificate SHA-256:');
      const token=new URLSearchParams(new URL(message.text.split('\n').at(-1)!).hash.slice(1)).get('t')!;
      const view=await f.service.openFiles(r.id,token);
      expect(view.files.map(x=>x.file)).toEqual(['sealed','certificate','proof']);
      for(const file of view.files){
        const bytes=await collect(await f.service.readSignedFile(r.id,token,file.file));
        expect(bytes.length).toBe(file.size);
        expect(createHash('sha256').update(bytes).digest('hex')).toBe(file.sha256);
      }
    }
    const filesToken=new URLSearchParams(new URL(f.messages.at(-1)!.text.split('\n').at(-1)!).hash.slice(1)).get('t')!;
    await expect(f.service.openFiles(r.id,'wrong')).rejects.toMatchObject({code:'link_invalid'});
    f.advance(90*86400000);
    await expect(f.service.openFiles(r.id,filesToken)).rejects.toMatchObject({code:'link_invalid'});
  }finally{await f.db.close();}
});
