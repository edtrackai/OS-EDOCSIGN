import { expect, it } from 'vitest';
import { serve } from '../server.js';

it('sets explicit whole-server connection, header and request limits', async () => {
  const service = await serve((_, response) => response.end('ok'), 0,
    { ping: async () => {}, close: async () => {} }, { start() {}, async stop() {} },
    { info() {}, warn() {}, error() {} });
  try {
    expect(service.server.maxConnections).toBeGreaterThan(300);
    expect(service.server.maxConnections).toBeLessThanOrEqual(1024);
    expect(service.server.headersTimeout).toBeLessThanOrEqual(15000);
    expect(service.server.requestTimeout).toBeGreaterThanOrEqual(1200000);
    expect(service.server.maxHeadersCount).toBeLessThanOrEqual(101);
  } finally { await service.close(); }
});

it('rejects excessive header lines before calling the application', async () => {
  const { createConnection } = await import('node:net');
  let called=false;
  const service=await serve((_,response)=>{called=true;response.end('ok');},0,
    {ping:async()=>{},close:async()=>{}},{start(){},async stop(){}},{info(){},warn(){},error(){}});
  try{
    const address=service.server.address();
    if(!address||typeof address==='string')throw new Error('Missing HTTP port');
    const reply=await new Promise<string>((resolve,reject)=>{
      const socket=createConnection({host:'127.0.0.1',port:address.port},()=>{
        socket.write('GET / HTTP/1.1\r\nHost: localhost\r\n'+Array.from({length:101},(_,i)=>'X-Test-'+i+': a\r\n').join('')+'\r\n');
      });
      let response='';socket.setEncoding('utf8');
      socket.on('data',chunk=>response+=chunk);socket.once('end',()=>resolve(response));socket.once('error',reject);
    });
    expect(reply).toContain('HTTP/1.1 431');
    expect(called).toBe(false);
  }finally{await service.close();}
});

it('closes incomplete headers and a continuously trickling request body at their absolute deadlines',async()=>{
  const { createConnection }=await import('node:net');
  const service=await serve((request,response)=>{request.resume();request.once('end',()=>response.end('ok'));},0,
    {ping:async()=>{},close:async()=>{}},{start(){},async stop(){}},{info(){},warn(){},error(){}});
  // Shorten only these limits in the test; the server's independent scan enforces them.
  service.server.headersTimeout=200;
  service.server.requestTimeout=400;
  try{
    const address=service.server.address();
    if(!address||typeof address==='string')throw new Error('Missing HTTP port');
    const port=address.port;
    async function trickle(prefix:string){
      const start=performance.now();
      const reply=await new Promise<string>((resolve,reject)=>{
        const socket=createConnection({host:'127.0.0.1',port},()=>socket.write(prefix));
        const timer=setInterval(()=>{if(!socket.destroyed)socket.write('x');},50);
        socket.setTimeout(2500,()=>{socket.destroy();reject(new Error('Request was not timed out'));});
        let response='';socket.setEncoding('utf8');socket.on('data',chunk=>response+=chunk);
        socket.once('error',reject);
        socket.once('close',()=>{clearInterval(timer);resolve(response);});
      });
      expect(reply).toContain('HTTP/1.1 408');
      expect(performance.now()-start).toBeLessThan(2000);
    }
    await trickle('GET / HTTP/1.1\r\nHost: localhost\r\nX-Incomplete: ');
    await trickle('POST / HTTP/1.1\r\nHost: localhost\r\nContent-Length: 10000\r\n\r\n');
  }finally{await service.close();}
},7000);

it('preserves previously used idle connections when ordinary requests arrive from the same peer', async () => {
  const { Agent, get } = await import('node:http');
  const { HTTP_SERVER_LIMITS } = await import('../server.js');
  const service = await serve((_, response) => response.end('ok'), 0,
    { ping: async () => {}, close: async () => {} }, { start() {}, async stop() {} },
    { info() {}, warn() {}, error() {} });
  const agents = Array.from({ length: HTTP_SERVER_LIMITS.waitingPerPeer + 1 }, () => new Agent({ keepAlive: true }));
  try {
    const address = service.server.address();
    if (!address || typeof address === 'string') throw new Error('Missing HTTP port');
    const port = address.port;
    function visit(agent: InstanceType<typeof Agent>) {
      return new Promise<boolean>((resolve, reject) => {
        const request = get({ host: '127.0.0.1', port, agent }, response => {
          response.resume();
          response.once('end', () => resolve(request.reusedSocket));
        });
        request.once('error', reject);
      });
    }
    for (const agent of agents) await visit(agent);
    expect(await visit(agents[0]!)).toBe(true);
  } finally {
    for (const agent of agents) agent.destroy();
    await service.close();
  }
});
