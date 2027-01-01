import { printableTime } from './logic.js';

/** The current recorded outcome, or null when the signer may continue. */
export function outcomePresentation(view) {
  const signed=view.signedAt?'You signed on '+printableTime(view.signedAt)+'. ':view.signerStatus==='signed'?'Your signature was recorded. ':'';
  const ended=view.endedAt?' on '+printableTime(view.endedAt):'';
  if(view.requestStatus==='voided')return view.completionFailed
    ? {title:'Request ended',message:signed+'The signed PDF could not be produced. The request ended'+ended+'. Contact the sender for more information.'}
    : {title:'Request cancelled',message:signed+'The request was cancelled'+ended+'. Contact the sender for more information.'};
  if(view.requestStatus==='expired')return {title:'Request expired',message:signed+'The request expired'+ended+'.'};
  if(view.requestStatus==='declined')return view.signerStatus==='declined'?{title:'Decline recorded',message:'You declined'+(view.declinedAt?' on '+printableTime(view.declinedAt):ended)+'. The request has ended.'}:{title:'Request declined',message:signed+'Another signer declined the request'+ended+'.'};
  if(view.requestStatus==='completed')return {title:'Document completed',message:signed+'Your signed files were ready'+ended+'. Ask the sender if the email with the files does not arrive.'};
  if(view.requestStatus==='completing')return {title:'Signature recorded',message:signed+(view.completionFailed
    ? 'Everyone has signed, but the signed PDF could not be produced yet. You do not need to sign again. Contact the sender for more information.'
    : 'Everyone has signed. The files are being prepared.')};
  if(view.signerStatus==='signed')return {title:'Signature recorded',message:signed+'Waiting for other signers.'};
  if(view.signerStatus==='declined')return {title:'Decline recorded',message:'The service recorded your decline.'};
  return null;
}
