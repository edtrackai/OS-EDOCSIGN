import { canBeSeen } from '../contract/index.js';
import type { EmailMessage, StoredMember } from '../contract/index.js';

const escape = (text: string) => text.replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`);
const block = (html: string) => `<p style="overflow-wrap:anywhere;word-break:break-word">${html}</p>`;
/** Like the emails to signers. */
const hello = ({ name }: About['member']) => canBeSeen(name) ? `Hello ${name},` : 'Hello,';
interface About { messageId: string; member: Pick<StoredMember, 'name' | 'email'>; company: string; baseUrl: string }

/** The code is neither in the subject nor at the beginning, because phones show both while they are locked. The address is where the service runs, never what a request said. */
export function codeEmail({ messageId, member, company, baseUrl, code }: About & { code: string }): EmailMessage {
  const before = `${hello(member)}\n\nSomebody asked to sign in to ${company} at ${baseUrl} with your email address.\nIf it was you, type this code on the page where you asked:`;
  const after = `It works once, within 60 minutes. If it was not you, do nothing.\nNever tell this code to anybody, also not to support, and type it only at ${baseUrl}.`;
  return { messageId, to: { name: member.name, email: member.email }, subject: 'Sign in to ' + company, text: `${before}\n\n${code}\n\n${after}\n`,
    html: block(escape(before).replaceAll('\n', '<br>')) + `<p style="font-size:24px;font-weight:bold;letter-spacing:2px">${escape(code)}</p>` + block(escape(after).replaceAll('\n', '<br>')) };
}
/** To the person and to every manager, because a device that somebody else set up is the one way into the account that nobody would see. */
export function deviceEmail({ messageId, member, company, baseUrl, about }: About & { about: string }): EmailMessage {
  const text = `${hello(member)}\n\nA device was set up to sign in as ${about}, manager of ${company}, at ${baseUrl}.\nIf this was not ${about}, remove this person now under People, or ask whoever runs the server.`;
  return { messageId, to: { name: member.name, email: member.email }, subject: 'A device was set up for ' + company, text: text + '\n', html: block(escape(text).replaceAll('\n', '<br>')) };
}
export function changeEmail({ messageId, member, company, baseUrl, about, what, by }: About & { about: Pick<StoredMember, 'name' | 'email'>; what: 'manager_added' | 'new_device'; by: string }): EmailMessage {
  const who = `${about.name} (${about.email})`, added = what === 'manager_added';
  const text = hello(member) + '\n\n' + (added ? `${by} made ${who} a manager of ${company} at ${baseUrl}.\nManagers see all documents of ${company} and can add and remove people.`
    : `${by} took away the devices of ${who}, manager of ${company} at ${baseUrl}, and has a code to set up a new one.`) + '\nIf this is not right, remove this person now under People, or ask whoever runs the server.';
  return { messageId, to: { name: member.name, email: member.email }, subject: (added ? 'New manager for ' : 'New device for a manager of ') + company, text: text + '\n', html: block(escape(text).replaceAll('\n', '<br>')) };
}
/** For a manager who signs in with a device. */
export function noticeEmail({ messageId, member, company, baseUrl }: About): EmailMessage {
  const text = `${hello(member)}\n\nSomebody asked to sign in to ${company} at ${baseUrl}.\nManagers sign in there with the button "Sign in with this device". If it was not you, do nothing.`;
  return { messageId, to: { name: member.name, email: member.email }, subject: 'Sign in to ' + company, text: text + '\n', html: block(escape(text).replaceAll('\n', '<br>')) };
}
