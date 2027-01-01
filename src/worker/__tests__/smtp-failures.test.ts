import {createServer,type Socket} from 'node:net';
import {expect,it} from 'vitest';
import {createMailer} from '../../mail/index.js';

const seconds=Number(process.env.SMTP_CAMPAIGN_SECONDS??0);
it('seed 1108: slow SMTP accepts, refuses or drops a message without changing its ID',async()=>{
  let mode:'slow'|'refuse'|'drop'='slow';
  const sockets=new Set<Socket>(),received:string[]=[];
  const server=createServer(socket=>{
    sockets.add(socket);socket.on('close',()=>sockets.delete(socket));
    socket.setEncoding('utf8');
    let buffer='',data=false;
    socket.write('220 local test SMTP\r\n');
    socket.on('data',chunk=>{
      buffer+=chunk;
      while(buffer.includes('\r\n')){
        const end=buffer.indexOf('\r\n'),line=buffer.slice(0,end);buffer=buffer.slice(end+2);
        if(data){
          if(line.toLowerCase().startsWith('message-id:'))received.push(line);
          if(line==='.'||mode==='drop'&&line.toLowerCase().startsWith('message-id:')){
            data=false;
            if(mode==='drop')socket.destroy();
            else if(mode==='refuse')socket.write('451 Please retry\r\n');
            else setTimeout(()=>{if(!socket.destroyed)socket.write('250 Accepted\r\n');},seconds?500:50);
          }
        }else if(/^EHLO|^HELO/i.test(line))socket.write('250 local\r\n');
        else if(/^DATA/i.test(line)){data=true;socket.write('354 End with dot\r\n');}
        else if(/^QUIT/i.test(line))socket.end('221 Bye\r\n');
        else socket.write('250 OK\r\n');
      }
    });
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const address=server.address();
  if(!address||typeof address==='string')throw new Error('Missing SMTP port');
  const mailer=createMailer({host:'127.0.0.1',port:address.port,from:'sender@example.com',user:undefined,pass:undefined});
  const message={messageId:'stable',to:{name:'Signer',email:'signer@example.com'},subject:'Test',text:'Test',html:'<p>Test</p>'};
  try{
    const deadline=performance.now()+seconds*1000;
    let rounds=0;
    do{
      mode='slow';await mailer.send(message);
      mode='refuse';await expect(mailer.send(message)).rejects.toThrow('Mail delivery failed');
      mode='drop';await expect(mailer.send(message)).rejects.toThrow('Mail delivery failed');
      mode='slow';await mailer.send(message);
      rounds++;
    }while(performance.now()<deadline);
    expect(received).toHaveLength(4*rounds);
    expect(new Set(received).size).toBe(1);
    console.log(`Seed 1108: ${rounds} rounds, ${rounds*4} SMTP attempts`);
  }finally{
    for(const socket of sockets)socket.destroy();
    await new Promise<void>(resolve=>server.close(()=>resolve()));
  }
},seconds?seconds*1000+30000:15000);
