import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import { databaseUrl } from '../store/__tests__/database.js';
import { integration, until } from './integration-fixture.js';
import { createPdfEngine } from '../pdf/index.js';
import { SENDER_CONFIRMATION, SigningViewSchema } from '../contract/index.js';

const state = vi.hoisted(() => ({ hold: false, workers: [] as EventEmitter[] }));
vi.mock('node:worker_threads', async importOriginal => {
  const actual = await importOriginal<typeof import('node:worker_threads')>();
  const { EventEmitter } = await import('node:events');
  return { ...actual, Worker: class extends EventEmitter {
    constructor(...args: ConstructorParameters<typeof actual.Worker>) {
      super();
      if (!state.hold) return new actual.Worker(...args);
      state.workers.push(this);
    }
    async terminate() { return 0; }
  }};
});

it.skipIf(!databaseUrl)('opens a real signing link with name fields while both PDF queue slots are busy', async () => {
  const f = await integration();
  const pending: Promise<unknown>[] = [];
  try {
    const service = await f.start(false);
    const { client } = await f.account(service);
    const doc = await client.uploadPdf(f.bytes, 'names.pdf');
    // Start the invitation using the normal worker; no PDF jobs remain at this point.
    await f.stop(service);
    const running = await f.start();
    const record = await client.createRequest({
      documentId:doc.id,title:'Names',senderName:'Sender',
      signers:[{key:'one',name:'Signer',email:'name@example.com',order:1},{key:'two',name:'م',email:'other@example.com',order:2}],
      placement:{mode:'fields',fields:[
        {signer:'one',type:'signature',page:1,x:10,y:20,width:100,height:40},
        {signer:'two',type:'signature',page:1,x:130,y:20,width:100,height:40},
        {signer:'two',type:'name',page:1,x:130,y:70,width:100,height:30},
      ]},
      senderConfirmation:{version:SENDER_CONFIRMATION.version,accepted:true,confirmedBy:'Sender'},
    });
    const link = new URL(await until(() => f.mailbox('name@example.com')));
    state.hold = true;
    const engine = createPdfEngine();
    pending.push(engine.inspect(f.bytes).catch(error => error), engine.inspect(f.bytes).catch(error => error));
    expect(state.workers).toHaveLength(2);
    const response = await fetch(new URL('/link' + link.pathname,link.origin), {
      headers:{authorization:'Bearer '+new URLSearchParams(link.hash.slice(1)).get('t')},
      signal:AbortSignal.timeout(1500),
    });
    expect(response.status).toBe(200);
    const view = SigningViewSchema.parse(await response.json());
    expect(view.otherFields.find(field => field.type==='name')?.text).toBe('[U+645]');
    expect(state.workers).toHaveLength(2);
    expect((await client.getRequest(record.id)).status).toBe('in_progress');
    await f.stop(running);
  } finally {
    state.hold=false;
    for(const worker of state.workers) worker.emit('error',new Error('Test release'));
    await Promise.allSettled(pending);
    await f.close();
  }
}, 30_000);
