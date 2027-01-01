import { expect, it } from 'vitest';
import { mailOptions, smtpOptions } from '../mail/index.js';

const from = 'sender@example.com';
const message = { messageId: 'invite-1', to: { name: 'Signer', email: 'signer@example.com' }, subject: 'Sign', text: 'Read', html: '<p>Read</p>' };
it('uses stable IDs and rejects header injection', () => {
  expect(mailOptions(from, message).messageId).toBe(mailOptions(from, message).messageId);
  expect(mailOptions(from, { ...message, messageId: 'invite-2' }).messageId).not.toBe(mailOptions(from, message).messageId);
  expect(() => mailOptions(from, { ...message, subject: 'Sign\r\nBcc: other@example.com' })).toThrow('Invalid mail headers');
});
it('requires authenticated TLS remotely and permits a local catcher', () => {
  const base = { from, port: 587, user: undefined, pass: undefined };
  expect(smtpOptions({ ...base, host: 'example.com' }).requireTLS).toBe(true);
  expect(smtpOptions({ ...base, host: 'localhost' }).requireTLS).toBe(false);
  expect(smtpOptions({ ...base, host: 'example.com', port: 465 }).secure).toBe(true);
});
