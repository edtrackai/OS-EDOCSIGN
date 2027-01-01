import nodemailer from 'nodemailer';
import {expect,it,vi} from 'vitest';
import {createMailer} from '../index.js';

it('acceptance wins when the whole-message deadline arrives with the SMTP result',async()=>{
  vi.useFakeTimers();
  const sendMail=vi.fn(async({signal}:{signal:AbortSignal})=>{
    await new Promise<void>(resolve=>signal.addEventListener('abort',()=>resolve(),{once:true}));
    return {accepted:['signer@example.com']};
  });
  const spy=vi.spyOn(nodemailer,'createTransport').mockReturnValue({sendMail} as unknown as ReturnType<typeof nodemailer.createTransport>);
  try{
    const mailer=createMailer({host:'127.0.0.1',port:25,from:'sender@example.com',user:undefined,pass:undefined},100);
    const sent=mailer.send({messageId:'test',to:{name:'Signer',email:'signer@example.com'},subject:'Sign',text:'Sign',html:'<p>Sign</p>'});
    await vi.advanceTimersByTimeAsync(100);
    await expect(sent).resolves.toBeUndefined();
    expect(sendMail).toHaveBeenCalledOnce();
  }finally{spy.mockRestore();vi.useRealTimers();}
});
