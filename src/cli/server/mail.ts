import { randomUUID } from 'node:crypto';
import nodemailer from 'nodemailer';
import { z } from 'zod';
import type { Config } from '../../config/index.js';
import { createMailer, mailDiagnostic, MailDeliveryError, smtpOptions } from '../../mail/index.js';
import { CommandError } from '../index.js';

export function mailProblem(error: unknown, smtp: Pick<Config['smtp'], 'host' | 'port'>): string {
  const { code, responseCode } = error instanceof MailDeliveryError ? error : mailDiagnostic(error);
  const where = `${smtp.host}, port ${smtp.port}`;
  if (code === 'EAUTH' || responseCode === 535) return 'The mail server refused the user name or the password. Many providers want a password that is made for programs, and not the one of the mailbox';
  if (code === 'EDNS' || code === 'ENOTFOUND' || code === 'EAI_AGAIN') return `The name of the mail server was not found: ${smtp.host}. Look for a typing mistake in SMTP_HOST`;
  // The mail library calls a refused connection a socket error too.
  const connecting = error instanceof Error && 'syscall' in error && error.syscall === 'connect';
  if (connecting || code === 'ETIMEDOUT' || code === 'ECONNREFUSED' || code === 'ECONNECTION' || code === 'EHOSTUNREACH' || code === 'ENETUNREACH')
    return `The mail server cannot be reached: ${where}. Some hosting companies block mail ports until you ask them, and some mail providers also offer port 2525`;
  if (code === 'ETLS' || code === 'ESOCKET') return `There was no safe connection to the mail server: ${where}. Check the port (587 or 465) and that the name is the one in its certificate`;
  if (code === 'EENVELOPE' || responseCode) return `The mail server refused the message${responseCode ? ` with the code ${responseCode}` : ''}. Check that it lets you send from the address in SMTP_FROM`;
  return `The mail server did not accept the connection: ${where}`;
}

/** Signs in to the mail server, and sends one message when there is an address for it. It names the service, but has no link. */
export async function checkMail({ smtp, baseUrl }: Pick<Config, 'smtp' | 'baseUrl'>, to?: string): Promise<string> {
  if (to !== undefined && !z.email().safeParse(to).success) throw new CommandError('The address for the test email is not an email address');
  const transport = nodemailer.createTransport(smtpOptions(smtp));
  try {
    await transport.verify();
    if (to) {
      const when = new Date().toISOString().slice(0, 16).replace('T', ' at ');
      const text = `This is only a test. The signing service on ${new URL(baseUrl).hostname} sent it on ${when} (UTC), because its operator asked for it. Nobody has to sign or answer anything.`;
      await createMailer(smtp).send({ messageId: randomUUID(), to: { name: '', email: to }, subject: 'Test of your signing service', text, html: `<p>${text}</p>` });
    }
    return smtp.user ? 'The mail server takes the user name and the password.' : 'The mail server answers. No SMTP_USER is set, so nobody signed in there.';
  } catch (error) { throw new CommandError(mailProblem(error, smtp)); }
  finally { transport.close(); }
}
