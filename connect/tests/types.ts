// Only checked by the compiler: the types that strangers copy must fit what the service really takes and gives.
import type * as contract from '../../src/contract/index.js';
import type { z } from 'zod';
import type { CreateOfficeSessionSchema, CreateRequestFromTemplateSchema, CreateSignatureRequestSchema } from '../../src/contract/index.js';
import { readWebhook, type Signing, type DocumentToSend, type Person, type SignatureRequest, type Signer, type Start, type TemplatePerson, type TemplateToSend, type WebhookEvent } from '../node/osedocsign.mjs';

// The copied file registers only for events of requests, so it never gets one about a batch.
declare const request: contract.SignatureRequest, event: Extract<contract.WebhookEvent, { data: { requestId: string } }>;
export const answers: [SignatureRequest, WebhookEvent] = [request, event];

/** The copied file takes any kind of box and any version of the statement, so that it does not have to change with them. */
type Without<T> = T extends unknown ? Omit<T, 'placement' | 'senderConfirmation'> : never;
declare const person: Person, start: Without<Start>, document: Without<DocumentToSend>, signers: Signer[], template: Without<TemplateToSend>, people: TemplatePerson[];
declare const senderConfirmation: contract.CreateSignatureRequestInput['senderConfirmation'];
export const session: z.input<typeof CreateOfficeSessionSchema> = { person, start };
export const sent: z.input<typeof CreateSignatureRequestSchema> = { ...document, signers, senderConfirmation };
export const filled: z.input<typeof CreateRequestFromTemplateSchema> = { ...template, people, senderConfirmation };

declare const signing: Signing, png: Uint8Array;
void signing.call('PUT', '/v1/account/look/logo', { customer: { id: 'customer-7' }, body: png });

readWebhook({}, Buffer.from('{}'), []);
// @ts-expect-error JSON that was already read has no signature that can be checked.
readWebhook({}, JSON.parse('{}') as object, []);
