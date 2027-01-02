import { readFileSync } from 'node:fs';
import { expect,it } from 'vitest';
import { openapi } from '../openapi.js';
import { API_ROUTES, LINK_ROUTES, SYSTEM_ROUTES, SENDER_CONFIRMATION } from '../../contract/index.js';
import { fixture } from './fixture.js';

it('documents all explicit HTTP operations in both directions, including readiness errors',async()=>{
  const f=await fixture();
  try{
    const document=await (await f.call('/openapi.json')).json();
    const expected=new Set([
      ...Object.values({...API_ROUTES,...LINK_ROUTES}).map(r=>r.method.toLowerCase()+' '+r.path.replace(/:(\w+)/g,'{$1}')),
      ...Object.values(SYSTEM_ROUTES).map(p=>'get '+p),
    ]);
    const actual=new Set(Object.entries(document.paths).flatMap(([path,methods])=>Object.keys(methods as object).map(method=>method+' '+path)));
    expect(actual).toEqual(expected);
    const bad=await f.call('/readyz?unknown=1');
    expect(bad.status).toBe(400);
    expect(document.paths['/readyz'].get.responses[400]).toBeDefined();
    expect(document.paths['/readyz'].get.responses[503]).toBeDefined();
    f.failReadiness();
    const unavailable=await f.call('/readyz');
    expect(unavailable.status).toBe(503);
    expect(await unavailable.json()).toMatchObject({error:{code:'unavailable'}});
    expect(document.paths['/healthz'].get.responses[200].content['application/json'].schema.properties.status.const).toBe('ok');
  }finally{await f.close();}
});
it('describes sender confirmation, filename limits, webhook delivery and only possible storage refusals',()=>{
  const d=openapi() as any;
  expect(d.paths['/v1/documents'].post.parameters.find((p:any)=>p.name==='filename').schema).toMatchObject({maxLength:1024,default:'document.pdf'});
  expect(d.paths['/v1/signature-requests'].post.requestBody.description).toContain(SENDER_CONFIRMATION.statement);
  expect(d.paths['/v1/signature-requests/{requestId}'].get.responses[507]).toBeUndefined();
  expect(d.paths['/v1/signature-requests/{requestId}'].get.responses[400].content['application/json'].schema.properties.error.properties.code.enum).not.toContain('idempotency_key_required');
  expect(d.paths['/v1/signature-requests'].post.responses[507]).toBeDefined();
  expect(d.webhooks.signatureRequestEvent.post.requestBody.content['application/json'].schema.anyOf.map((form:any)=>Object.keys(form.properties.data.properties)[0])).toEqual(['requestId','batchId']);
  expect(d.webhooks.signatureRequestEvent.post.description).toContain('remainder of the 10-second delivery budget');
  expect(d.webhooks.signatureRequestEvent.post.description).toContain('same webhook-id');
});

it('README lists exactly the explicit machine endpoints',()=>{
  const readme=readFileSync('README.md','utf8');
  const documented=new Set([...readme.matchAll(/^\| `(GET|POST|PUT|DELETE) (\/[^ `]+)` \|/gm)].map(match=>match[1]+' '+match[2]));
  const expected=new Set([
    ...Object.values({...API_ROUTES,...LINK_ROUTES}).map(route=>route.method+' '+route.path.replace(/:(\w+)/g,'{$1}')),
    ...Object.values(SYSTEM_ROUTES).map(path=>'GET '+path),
  ]);
  expect(documented).toEqual(expected);
});
