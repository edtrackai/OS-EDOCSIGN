import type {AccountTx, EvidenceEvent, SignatureRequest, StoredRequest, StoredSignerSecret} from '../contract/index.js';

/** Private delivery bookkeeping. Acceptance is distinct from the possibility of contact. */
export type ContactRecord = StoredSignerSecret & {attemptedGeneration:number;attemptedAt:string|null;outcomeMessageId?:string};

export function contacted(secret:StoredSignerSecret):boolean {
  return secret.sentGeneration>0||(secret as ContactRecord).attemptedGeneration>0;
}

/** The earliest reminder that is planned for anybody. Every end of a request and every new link clears them. */
export function nextReminder(r:StoredRequest):string|null {
  return r.signerSecrets.flatMap(s=>s.reminder?.nextAt??[]).sort()[0]??null;
}

/** Called with the request locked. Evidence sequence, rather than the wall clock, breaks ties. */
export async function evidenceTime(tx:AccountTx,requestId:string,proposed:string,clockMoved:(backwardsMs:number)=>void):Promise<string>{
  const indexed=tx as AccountTx & {lastEvidenceAt?:(id:string)=>Promise<string|null>};
  const last=indexed.lastEvidenceAt?await indexed.lastEvidenceAt(requestId):(await tx.listEvidence(requestId)).at(-1)?.occurredAt;
  if(last&&Date.parse(proposed)<Date.parse(last)){
    clockMoved(Date.parse(last)-Date.parse(proposed));
    return last;
  }
  return proposed;
}

/** The operator's void evidence has neither an API key nor a person; a customer-supplied reason cannot establish a completion failure. */
export function isCompletionFailed(request:Pick<SignatureRequest,'status'|'problem'>, ending?:EvidenceEvent):boolean {
  if(request.status==='completing')return request.problem==='completion_failed';
  return request.status==='voided'&&ending?.type==='voided'&&ending.apiKeyId===null&&ending.person===undefined&&
    (ending.reason?.startsWith('Sealing failed: ')??false);
}

/** What the sender confirmed about the document: at sending when it was asked there, otherwise when the request was made. */
export function senderStatement(events: readonly Pick<EvidenceEvent, 'type' | 'statement'>[]): EvidenceEvent['statement'] {
  return events.find(event => event.type === 'sent' && event.statement !== null)?.statement ??
    events.find(event => event.type === 'created')?.statement ?? null;
}
