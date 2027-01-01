import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type Socket } from 'node:net';
import { createSecureContext, TLSSocket } from 'node:tls';
import pg from 'pg';
import { expect, it } from 'vitest';
import { databaseConnection } from './index.js';

it('verify-full actually rejects a trusted certificate for the wrong remote address',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'esign-db-cert-'));
  const sockets=new Set<Socket>();
  const keyPath=join(directory,'key.pem'),certPath=join(directory,'cert.pem');
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=wrong.example.com',
    '-addext','subjectAltName=DNS:wrong.example.com','-keyout',keyPath,'-out',certPath],{stdio:'ignore'});
  const context=createSecureContext({key:await readFile(keyPath),cert:await readFile(certPath)});
  const server=createServer(socket=>{
    sockets.add(socket);socket.on('close',()=>sockets.delete(socket));socket.on('error',()=>{});
    socket.once('data',()=>{
      socket.write('S');
      const tls=new TLSSocket(socket,{isServer:true,secureContext:context});
      tls.on('error',()=>{});
    });
  });
  try{
    await new Promise<void>(resolve=>server.listen(0,'127.0.0.2',resolve));
    const address=server.address();
    if(!address||typeof address==='string')throw new Error('Missing local test address');
    const url=new URL('postgres://test@127.0.0.2:'+address.port+'/test');
    url.searchParams.set('sslrootcert',certPath);
    const connectionString=databaseConnection('DATABASE_URL',{DATABASE_URL:url.toString()});
    const client=new pg.Client({connectionString,connectionTimeoutMillis:2000});
    try{await expect(client.connect()).rejects.toMatchObject({code:'ERR_TLS_CERT_ALTNAME_INVALID'});}
    finally{await client.end();}
  }finally{
    for(const socket of sockets)socket.destroy();
    await new Promise<void>(resolve=>server.close(()=>resolve()));
    await rm(directory,{recursive:true,force:true});
  }
},10000);
