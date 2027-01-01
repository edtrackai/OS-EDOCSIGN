import type { RequestListener, Server } from 'node:http';
import { createServer } from 'node:http';
import type { Socket } from 'node:net';
import type { Logger, Store } from './contract/index.js';

export const HTTP_SERVER_LIMITS = {
  connections: 512,
  waitingForHeaders: 384,
  waitingPerPeer: 64,
  headersMs: 10_000,
  requestMs: 20 * 60_000,
  unreadBodyCheckMs: 1000,
  unreadBodyMs: 120_000,
  unreadBodyBytesPerCheck: 16 * 1024,
  headerLines: 100,
  headerBytes: 16 * 1024,
  keepAliveMs: 15_000,
} as const;

type PendingOperations = () => readonly Record<string, unknown>[];
const httpDrains=new WeakMap<RequestListener,{drain:()=>Promise<void>;pending?:PendingOperations}>();
export function registerHttpDrain(app:RequestListener,drain:()=>Promise<void>,pending?:PendingOperations){httpDrains.set(app,{drain,pending});}


async function within(work: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      work.then(() => true),
      new Promise<false>(resolve => { timer = setTimeout(() => resolve(false), ms); }),
    ]);
  } finally { clearTimeout(timer); }
}

export async function serve(app: RequestListener, port: number, store: Pick<Store, 'ping' | 'close'>,
  worker: { start(): void; stop(): Promise<void>; pending?: PendingOperations }, logger: Logger, shutdownMs = 30_000, inactivityMs = 150_000, listenHost = '127.0.0.1'): Promise<{ server: Server; close(): Promise<void> }> {
  await store.ping();
  const limits=HTTP_SERVER_LIMITS;
  let closing: Promise<void> | undefined;
  const waiting=new Map<Socket,string>();
  const byPeer=new Map<string,Set<Socket>>();
  // Express already compiles the configured proxy trust policy for client addresses.
  const trustProxy=(app as RequestListener & { get?(name: string): unknown }).get?.('trust proxy fn');
  function removeWaiting(socket:Socket){
    const peer=waiting.get(socket);
    if(peer===undefined)return;
    waiting.delete(socket);
    const sockets=byPeer.get(peer)!;
    sockets.delete(socket);
    if(!sockets.size)byPeer.delete(peer);
  }
  function evict(socket:Socket|undefined){
    if(!socket)return;
    removeWaiting(socket);
    socket.destroy();
  }
  function waitForHeaders(socket:Socket){
    if(socket.destroyed||waiting.has(socket))return;
    const peer=socket.remoteAddress??'';
    const peers=byPeer.get(peer);
    const trusted=typeof trustProxy==='function'&&trustProxy(peer,0);
    if(!trusted&&peers&&peers.size>=limits.waitingPerPeer)evict(peers.values().next().value);
    if(waiting.size>=limits.waitingForHeaders)evict(waiting.keys().next().value);
    const sockets=byPeer.get(peer)??new Set<Socket>();
    sockets.add(socket);
    byPeer.set(peer,sockets);
    waiting.set(socket,peer);
  }
  const server = createServer({
    headersTimeout:limits.headersMs,requestTimeout:limits.requestMs,connectionsCheckingInterval:1000,
    maxHeaderSize:limits.headerBytes,keepAliveTimeout:limits.keepAliveMs,
  },(request,response)=>{
    // Once headers arrive, the HTTP parser owns this connection's deadlines,
    // including subsequent requests and idle keep-alive time.
    removeWaiting(request.socket);
    response.once('finish',()=>{
      if(closing)setImmediate(()=>server.closeIdleConnections());
      // An answered request needs no more of its body. Many clients read the
      // answer only after sending everything, so let a steady sender finish.
      // Do not let a slow one keep the connection.
      if(!request.complete&&!request.socket.destroyed){
        const socket=request.socket,end=Date.now()+limits.unreadBodyMs;
        let received=socket.bytesRead;
        const timer=setInterval(()=>{
          if(request.complete){clearInterval(timer);return;}
          if(Date.now()>=end||socket.bytesRead-received<limits.unreadBodyBytesPerCheck)socket.destroy();
          received=socket.bytesRead;
        },limits.unreadBodyCheckMs);
        socket.once('close',()=>clearInterval(timer));
      }
    });
    // Node truncates header arrays at maxHeadersCount. Keep one sentinel line so
    // over-limit requests are rejected instead of silently losing headers.
    if(request.rawHeaders.length/2>limits.headerLines){
      response.writeHead(431,{connection:'close'});response.end();return;
    }
    app(request,response);
  });
  server.maxConnections=limits.connections;
  server.maxHeadersCount=limits.headerLines+1;
  server.on('connection',socket=>{
    waitForHeaders(socket);
    socket.once('close',()=>removeWaiting(socket));
  });
  server.setTimeout(inactivityMs, socket => socket.destroy());
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, listenHost, () => {
      server.removeListener('error', reject);
      resolve();
    });
  });
  worker.start();
  logger.info('service_started', { port });
  return {
    server,
    close() {
      closing ??= (async () => {
        try {
          const drained = new Promise<void>((resolve, reject) =>
            server.close(error => error ? reject(error) : resolve()));
          server.closeIdleConnections();
          const http=httpDrains.get(app);
          const pending=new Map<string,PendingOperations|undefined>();
          const track=(kind:string,work:Promise<unknown>,details?:PendingOperations)=>{pending.set(kind,details);return work.finally(()=>pending.delete(kind));};
          if (!await within(Promise.all([track('http_connections',drained),track('http_requests',http?.drain()??Promise.resolve(),http?.pending),track('worker',worker.stop(),worker.pending)]), shutdownMs)) {
            for(const [kind,details] of pending){
              const operations=details?.();
              for(const fields of operations?.length?operations:[{kind}]){
                const {kind,route,method,jobId,requestId,attempt}=fields;
                logger.warn('shutdown_drain_timeout',{kind,...(route===undefined?{}:{route}),...(method===undefined?{}:{method}),
                  ...(jobId===undefined?{}:{jobId}),...(requestId===undefined?{}:{requestId}),...(attempt===undefined?{}:{attempt})});
              }
            }
          }
        } finally {
          server.closeAllConnections();
          if (!await within(store.close(), 3000)) logger.warn('shutdown_store_timeout',{kind:'store_close'});
        }
      })();
      return closing;
    },
  };
}
