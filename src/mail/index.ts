import nodemailer from 'nodemailer';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { type EmailMessage, type Mailer } from '../contract/index.js';
import { isLoopback, type Config } from '../config/index.js';

export function smtpOptions(config: Config['smtp']) {
  return {
    host: config.host, port: config.port, secure: config.port === 465,
    requireTLS: !isLoopback(config.host) && config.port !== 465,
    tls: { rejectUnauthorized: true },
    ...(config.user ? { auth: { user: config.user, pass: config.pass } } : {}),
    connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 30_000,
    logger: false, debug: false,
  };
}

const hashOf = (messageId: string) => createHash('sha256').update(messageId).digest('hex');
/** Every email names its picture after itself, so that no mail program shows the logo of one sender in the email of another. */
export const logoCid = (messageId: string) => hashOf(messageId).slice(0, 32) + '@logo';

export function mailOptions(from: string, message: EmailMessage) {
  if (!z.email().safeParse(from).success || !z.email().safeParse(message.to.email).success ||
      /[\r\n\x00]/.test(message.to.name + message.subject))
    throw new Error('Invalid mail headers');
  return {
    from, to: { address: message.to.email, name: message.to.name },
    subject: message.subject, text: message.text, html: message.html,
    messageId: `<${hashOf(message.messageId)}@${from.split('@')[1]}>`,
    disableFileAccess: true, disableUrlAccess: true,
    ...(message.logo ? { attachments: [{ filename: 'logo.png', content: Buffer.from(message.logo), contentType: 'image/png', contentDisposition: 'inline' as const, cid: logoCid(message.messageId) }] } : {}),
  };
}

const smtpCodes=new Set(['EAUTH','ECONNECTION','ETIMEDOUT','ESOCKET','EENVELOPE','EMESSAGE','EDNS','EPROTOCOL','ECONNREFUSED','ECONNRESET','EPIPE','EHOSTUNREACH','ENETUNREACH','EAI_AGAIN','ENOTFOUND','ETLS','ESTREAM','EMAXLIMIT','EMAXMESSAGE']);

/** The steps before the text of an email, and a refusal. `ESOCKET` and `ECONNECTION` can also come after the last line of it. */
const beforeSending=new Set(['EAUTH','EDNS','ETLS','EENVELOPE','EMESSAGE','ECONNREFUSED','EHOSTUNREACH','ENETUNREACH','EAI_AGAIN','ENOTFOUND']);
/** Nobody answered at the address. With several addresses there is one error for each. */
const neverConnected=(error:unknown):boolean=>error instanceof AggregateError?error.errors.length>0&&error.errors.every(neverConnected):error instanceof Error&&(error as {syscall?:unknown}).syscall==='connect';

export class MailDeliveryError extends Error {
  readonly code?:string;
  readonly responseCode?:number;
  /** True only when it is certain that the mail server did not take the email. After a timeout or a lost connection it may still arrive. */
  readonly notTaken:boolean;
  constructor(code?:string,responseCode?:number,notTaken=false){
    super('Mail delivery failed');
    this.name='MailDeliveryError';
    this.code=code;
    this.responseCode=responseCode;
    this.notTaken=notTaken||responseCode!==undefined||(code!==undefined&&beforeSending.has(code));
  }
}

/** Preserve only recognised transport codes and numeric SMTP replies, never raw SMTP text or addresses. */
export function mailDiagnostic(error:unknown):MailDeliveryError {
  let code:string|undefined,responseCode:number|undefined,notTaken=false;
  let current=error;
  for(let i=0;i<4&&current instanceof Error;i++){
    const candidate=current as Error & {code?:unknown;responseCode?:unknown};
    if(!code&&typeof candidate.code==='string'&&smtpCodes.has(candidate.code))code=candidate.code;
    if(responseCode===undefined&&typeof candidate.responseCode==='number'&&Number.isInteger(candidate.responseCode)&&/^[245][0-9]{2}$/.test(String(candidate.responseCode)))responseCode=candidate.responseCode;
    if(neverConnected(candidate)||(candidate instanceof MailDeliveryError&&candidate.notTaken))notTaken=true;
    current=candidate.cause;
  }
  return new MailDeliveryError(code,responseCode,notTaken);
}

export interface CancellableMailer extends Mailer {
  send(message:EmailMessage,signal?:AbortSignal):Promise<void>;
}

export function createMailer(config: Config['smtp'],timeoutMs=60_000): CancellableMailer {
  if(!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>60_000)throw new RangeError('Invalid mail timeout');
  const transport = nodemailer.createTransport(smtpOptions(config));
  return {
    async send(message,signal) {
      signal?.throwIfAborted();
      const deadline=new AbortController();
      const timer=setTimeout(()=>deadline.abort(),timeoutMs);
      const cancellation=signal?AbortSignal.any([signal,deadline.signal]):deadline.signal;
      try {
        const result = await Promise.resolve().then(()=>transport.sendMail({...mailOptions(config.from, message),signal:cancellation})).catch(cause=>{
          if(deadline.signal.aborted)throw new MailDeliveryError('ETIMEDOUT');
          throw mailDiagnostic(cause);
        });
        // Acceptance is final even if cancellation has arrived in the meantime.
        if (!result.accepted.length) throw new MailDeliveryError(undefined,undefined,true);
      }finally{clearTimeout(timer);}
    },
  };
}
