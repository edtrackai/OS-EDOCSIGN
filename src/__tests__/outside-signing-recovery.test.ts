import { expect, it, vi } from 'vitest';
import { sha256, signFromLink } from '../../examples/outside-client/client.mjs';
import { SIGNER_CONSENT_VERSION, type SigningOutcome } from '../contract/index.js';

const link='https://example.com/sign/request#t=disposable';
const bytes=Buffer.from('PDF');
const outcome:SigningOutcome={title:'Agreement',senderName:'Sender',signerName:'Signer',signerStatus:'viewed',requestStatus:'in_progress',signedAt:null,declinedAt:null,endedAt:null,completionFailed:false};
const view={signerName:'Signer',documentSha256:sha256(bytes),printedDate:'2026-01-01 UTC',consent:{version:SIGNER_CONSENT_VERSION}};

it('asks for the outcome after the signing response is lost',async()=>{
  const fetcher=vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(view))
    .mockResolvedValueOnce(new Response(bytes))
    .mockRejectedValueOnce(new Error('Connection closed'))
    .mockResolvedValueOnce(Response.json({...outcome,signerStatus:'signed',requestStatus:'completing',signedAt:'2026-01-01T00:00:00Z'}));
  vi.stubGlobal('fetch',fetcher);
  try{
    expect(await signFromLink(link)).toEqual(view);
    expect(new URL(String(fetcher.mock.calls[3]![0])).pathname).toBe('/link/sign/request/outcome');
    expect(fetcher).toHaveBeenCalledTimes(4);
  }finally{vi.unstubAllGlobals();}
});

it('reads the new printed date before retrying a refused signature',async()=>{
  const next={...view,printedDate:'2026-01-02 UTC'};
  const fetcher=vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(view))
    .mockResolvedValueOnce(new Response(bytes))
    .mockResolvedValueOnce(Response.json({error:{code:'date_changed'}},{status:409}))
    .mockResolvedValueOnce(Response.json(outcome))
    .mockResolvedValueOnce(Response.json(next))
    .mockResolvedValueOnce(new Response(null,{status:204}));
  vi.stubGlobal('fetch',fetcher);
  try{
    expect(await signFromLink(link)).toEqual(next);
    expect(JSON.parse(String(fetcher.mock.calls[2]![1]?.body)).printedDate).toBe(view.printedDate);
    expect(new URL(String(fetcher.mock.calls[3]![0])).pathname).toBe('/link/sign/request/outcome');
    expect(JSON.parse(String(fetcher.mock.calls[5]![1]?.body)).printedDate).toBe(next.printedDate);
    expect(fetcher).toHaveBeenCalledTimes(6);
  }finally{vi.unstubAllGlobals();}
});
