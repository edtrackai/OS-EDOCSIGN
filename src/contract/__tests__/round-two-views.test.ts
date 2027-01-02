import { expect, it } from 'vitest';
import { EvidenceEventSchema, FilesViewSchema, PlacementViewSchema, SigningViewSchema, SignatureRequestSchema } from '../index.js';

const instant='2026-12-31T12:00:00Z';
const hash='a'.repeat(64);
const signerId='sgn_'+'a'.repeat(26);
const pages=[{widthPt:600,heightPt:800}];
const placement={mode:'signature_page'};
const signer={id:signerId,key:'one',name:'Signer',order:1};

it('returns only the placement information needed by a link holder',()=>{
  const view={revision:0,title:'Agreement',signers:[signer],placement,pages,expiresAt:instant};
  expect(PlacementViewSchema.parse(view)).toEqual(view);
  const result=PlacementViewSchema.safeParse({...view,metadata:{private:'value'},signers:[{...signer,email:'signer@example.com'}]});
  if(result.success)expect(result.data).toEqual(view);
});

it('describes the signer files with sizes, expiry and hashes',()=>{
  const view={title:'Agreement',senderName:'Sender',signerName:'Signer',completedAt:instant,expiresAt:instant,
    files:['sealed','certificate','proof'].map(file=>({file,size:100,sha256:hash}))};
  expect(FilesViewSchema.parse(view)).toEqual(view);
  expect(FilesViewSchema.safeParse({...view,files:[{file:'original',size:100,sha256:hash}]}).success).toBe(false);
  expect(FilesViewSchema.safeParse({...view,files:[{file:'proof',size:-1,sha256:hash}]}).success).toBe(false);
});

it('includes the signature page, exact date and prior typed text in the signing view',()=>{
  const view={title:'Agreement',senderName:'Sender',message:null,signerName:'Signer',documentSha256:hash,pages,
    fields:[],otherFields:[],consent:{version:'2026-12-31.v1',text:'I agree'},expiresAt:instant,addsSignaturePage:true,
    printedDate:'2026-12-31 UTC',nameDifferenceStatement:'I confirm the difference',signers:[{name:'Signer',order:1,status:'signed',signedAt:instant,signature:{method:'typed',typedName:'Signer'}}]};
  expect(SigningViewSchema.parse(view)).toEqual(view);
});

it('records the typed signature and completed file hashes in evidence',()=>{
  const base={id:'evd_'+'a'.repeat(26),occurredAt:instant,documentSha256:hash,signerId,apiKeyId:null,ip:null,userAgent:null,
    statement:null,reason:null};
  const signed={...base,type:'signed',signature:{method:'typed',typedName:'Signer',imageSha256:null,nameDifferenceStatement:null},files:null};
  expect(EvidenceEventSchema.parse(signed)).toEqual(signed);
  const done={...base,type:'completed',signerId:null,signature:null,files:{sealedSha256:hash,certificateSha256:hash}};
  expect(EvidenceEventSchema.parse(done)).toEqual(done);
});

it('exposes completion problems, proof hashes and printed-name warnings',()=>{
  const record={id:'req_'+'a'.repeat(26),documentId:'doc_'+'a'.repeat(26),title:'Agreement',message:null,senderName:'Sender',
    status:'completing',signers:[{...signer,email:'signer@example.com',status:'signed',viewedAt:instant,signedAt:instant,declinedAt:null}],
    placement,metadata:{},expiresAt:instant,createdAt:instant,sentAt:instant,completedAt:null,problem:'completion_failed',
    warnings:[{code:'name_printed_as_codes',signerId,printed:'[U+1234]'}],
    hashes:{original:hash,presented:hash,sealed:null,certificate:null,proof:null}};
  expect(SignatureRequestSchema.parse(record)).toEqual(record);
});
