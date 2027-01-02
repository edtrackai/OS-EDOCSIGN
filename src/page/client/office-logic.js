import { errorMessage } from './logic.js';

export const statusNames = {
  draft: 'Not sent yet', in_progress: 'Waiting for signatures', completing: 'Preparing the signed files',
  completed: 'Finished', declined: 'Declined', voided: 'Cancelled', expired: 'Ran out of time',
};
const personStatus = {
  waiting: 'not their turn yet', invited: 'invited', viewed: 'opened the document', signed: 'signed', declined: 'declined',
};
export function describeSigner(signer, requestStatus) {
  if (requestStatus === 'draft') return 'not invited yet';
  const at = signer.signedAt ?? signer.declinedAt ?? (signer.status === 'viewed' ? signer.viewedAt : null);
  return personStatus[signer.status] + (at ? ' ' + localTime(at) : '');
}
export function localTime(instant) {
  return new Date(instant).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

const history = {
  created: 'Draft made', sent: 'Sent', invited: 'Invitation accepted by the mail server', invite_failed: 'An invitation could not be sent',
  link_opened: 'Link opened', document_delivered: 'Document downloaded for reading', placement_changed: 'Boxes changed', signed: 'Signed',
  declined: 'Declined', resent: 'New links sent', voided: 'Cancelled', expired: 'Ran out of time', completed: 'Signed files ready',
  completion_failed: 'The signed files could not be made',
};
export function describeEvent(event, signers) {
  const who = signers.find(signer => signer.id === event.signerId)?.name ?? event.person?.name;
  const reason = event.reason && ['declined', 'voided'].includes(event.type) ? ' – “' + event.reason + '”' : '';
  return localTime(event.occurredAt) + ': ' + (history[event.type] ?? event.type) + (who ? ' (' + who + ')' : '') + reason;
}

/** The rows as typed in, in order. `together` gives everybody the same turn. */
export function signersFrom(rows, together) {
  return rows.map((row, index) => ({ key: 'person' + (index + 1), name: row.name.trim(), email: row.email.trim(), order: together ? 1 : index + 1 }));
}
export function titleFrom(filename) {
  return filename.replace(/\.pdf$/i, '').replace(/[_\s]+/g, ' ').trim().slice(0, 200);
}
export function fileName(title, file) {
  const base = title.replace(/[\\/:*?"<>|\p{Cc}]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'document';
  return base + { sealed: ' (signed).pdf', certificate: ' (certificate).pdf', proof: ' (proof).json', original: ' (original).pdf', presented: '.pdf' }[file];
}

/** The boxes as the placing page numbers them, with the person's name instead of an id. */
export function describeBoxes(placement, signers) {
  if (placement.mode !== 'fields') return [];
  return placement.fields.map((field, index) => 'Box ' + (index + 1) + ': ' + (signers.find(signer => signer.id === field.signerId)?.name ?? 'Unknown') +
    ' – ' + field.type + ', page ' + field.page);
}

const labels = { title: 'Title', message: 'Message', senderName: 'Sender', expiresInDays: 'Days to sign', documentId: 'Document' };
const own = {
  invalid_state: 'Something changed in the meantime, so this is no longer possible. Open the document again to see where it stands.',
  placement_changed: 'The boxes were changed in another window. Check the document again before you send it.',
  not_found: 'This document could not be found.',
  connection: 'The connection was lost. Check it and try again.',
  hash: 'The downloaded file is not complete. Try again.',
};
export function officeMessage(error) {
  const issues = Array.isArray(error?.issues) ? error.issues.filter(issue => typeof issue?.message === 'string') : [];
  if (issues.length) return issues.map(({ path = '', message }) => {
    const person = /^signers\.(\d+)(?:\.(\w+))?/.exec(path);
    const label = person ? 'Person ' + (Number(person[1]) + 1) + (person[2] ? ', ' + person[2] : '') : labels[path];
    return (label ? label + ': ' : '') + message;
  }).join('\n');
  return own[error?.code] ?? (typeof error?.message === 'string' && error.message ? error.message : errorMessage(error?.code));
}
