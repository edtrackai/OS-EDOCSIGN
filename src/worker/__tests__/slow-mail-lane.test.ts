import {expect,it,vi} from 'vitest';
import {createWorker} from '../index.js';
import type {ClaimedJob,Job} from '../../contract/index.js';

it('three blocked invitation sends cannot starve a ready finalisation',async()=>{
  const jobs:ClaimedJob[]=[
    ...Array.from({length:3},(_,i):ClaimedJob=>({id:'invite-'+i,attempt:1,tries:1,exhausted:false,job:{kind:'invite_signer',accountId:'a',requestId:'r'+i,signerId:'s',linkGeneration:1}})),
    {id:'finalise',attempt:1,tries:1,exhausted:false,job:{kind:'finalise_request',accountId:'b',requestId:'r'}},
  ];
  let release!:()=>void;
  const hold=new Promise<void>(r=>{release=r;});
  const runFinalise=vi.fn(async()=>{});
  const worker=createWorker({
    system:{async claimJobs(limit,_lease,kinds?:readonly Job['kind'][]){
      const selected=jobs.filter(j=>!kinds||kinds.includes(j.job.kind)).slice(0,limit);
      for(const job of selected)jobs.splice(jobs.indexOf(job),1);
      return selected;
    },async completeClaim(){return true;},async releaseClaim(){return true;},async failClaim(){return true;},async extendClaim(){return true;},async cleanUp(){}},
    signing:{async runInviteSigner(){await hold;},async runNotifyOutcome(){},runFinalise,async runRemindSigner(){},async expireDue(){return 0;},async remindDue(){return 0;}},
    webhooks:{async runFanOut(){},async runDelivery(){}},clock:{now:()=>new Date()},logger:{info(){},warn(){},error(){}},retryDelaySeconds:()=>null,
  });
  worker.start();
  try{await vi.waitFor(()=>expect(runFinalise).toHaveBeenCalledOnce(),{timeout:500});}
  finally{release();await worker.stop();}
});
