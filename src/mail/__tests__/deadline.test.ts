import {createServer,type Socket} from 'node:net';
import {once} from 'node:events';
import {expect,it} from 'vitest';
import {createMailer} from '../index.js';

const message={messageId:'test',to:{name:'Signer',email:'signer@example.com'},subject:'Sign',text:'Sign',html:'<p>Sign</p>'};
it('cancels a trickling SMTP connection at the whole-message deadline',async()=>{
  const sockets=new Set<Socket>();let closed=false;
  const server=createServer(socket=>{
    sockets.add(socket);
    socket.write('220 example.com Ready\r\n');
    socket.on('data',()=>{});
    const timer=setInterval(()=>socket.write(' '),20);
    socket.on('close',()=>{clearInterval(timer);sockets.delete(socket);closed=true;});
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  try{
    const port=(server.address() as {port:number}).port;
    const mailer=createMailer({host:'127.0.0.1',port,from:'sender@example.com',user:undefined,pass:undefined},100);
    const start=performance.now();
    const result=await Promise.race([mailer.send(message).then(()=>false,()=>true),new Promise<boolean>(resolve=>setTimeout(()=>resolve(false),500))]);
    expect(result).toBe(true);expect(performance.now()-start).toBeLessThan(500);
    await new Promise(resolve=>setTimeout(resolve,30));expect(closed).toBe(true);
  }finally{for(const socket of sockets)socket.destroy();await new Promise<void>(resolve=>server.close(()=>resolve()));}
});

it('closes the SMTP socket immediately when its job is cancelled',async()=>{
  const sockets=new Set<Socket>();
  const server=createServer(socket=>{sockets.add(socket);socket.on('close',()=>sockets.delete(socket));});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  try{
    const connected=once(server,'connection');
    const controller=new AbortController();
    const port=(server.address() as {port:number}).port;
    const mailer=createMailer({host:'127.0.0.1',port,from:'sender@example.com',user:undefined,pass:undefined});
    const sent=mailer.send(message,controller.signal);
    const rejected=expect(sent).rejects.toThrow();
    const [socket]=await connected as [Socket];
    const closed=once(socket,'close');
    controller.abort();
    await rejected;await closed;
    expect(sockets.size).toBe(0);
  }finally{for(const socket of sockets)socket.destroy();await new Promise<void>(resolve=>server.close(()=>resolve()));}
});
