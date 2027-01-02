import { expect, it } from 'vitest';
import { readConfig } from '../../../config/index.js';
import { allowFrame, checkService, formatFiles, newSettings, parseFiles, parseValues, restoredSettings, type Values } from '../settings.js';

const password = `a$b#c'd"e\\f g\`h`;
const answers = (more: Record<string, string> = {}): Values => new Map(Object.entries({ ADDRESS: 'signing.example.com', SMTP_HOST: 'mail.example.com',
  SMTP_FROM: 'signing@example.com', SMTP_USER: 'signing@example.com', SMTP_PASSWORD: password, ...more }));
const files = (name: string, values: Values) => [...values].map(([key, value]) => `${name} ${key}=${value}\n`).join('');

it('makes complete settings with new keys that the service accepts', () => {
  const made = newSettings(answers());
  const config = readConfig(Object.fromEntries(made.service));
  expect(config.baseUrl).toBe('https://signing.example.com');
  expect(config.smtp.pass).toBe(password);
  expect(config).toMatchObject({ trustProxy: 1, listenHost: '0.0.0.0', port: 3000 });
  expect(made.server.get('OSEDOCSIGN_OUTGOING')).toBe('send');
  const secrets = (settings: typeof made) => ['LINK_KEY', 'WEBHOOK_ENCRYPTION_KEY', 'PROOF_SIGNING_KEY', 'DATABASE_URL'].map(key => settings.service.get(key)).concat(settings.admin.get('POSTGRES_PASSWORD'));
  const other = newSettings(answers());
  expect(new Set([...secrets(made), ...secrets(other)]).size).toBe(10);
  // The running service gets nothing of the administrator, and the file without secrets has none.
  expect([...made.service.values()].join()).not.toContain('migrator');
  for (const secret of secrets(made)) expect([...made.server.values()].join()).not.toContain(secret);
});

it('keeps every character of a value on its way through the files', () => {
  const made = newSettings(answers());
  const again = parseFiles(formatFiles(made), ['service', 'admin', 'server']);
  expect(again.service).toEqual(made.service);
  expect(again.service!.get('SMTP_PASSWORD')).toBe(password);
});

it.each([
  [{ ADDRESS: '' }, 'ADDRESS must be'], [{ ADDRESS: 'http://signing.example.com' }, 'ADDRESS must start'], [{ ADDRESS: 'https://203.0.113.7' }, 'full name'],
  [{ ADDRESS: 'https://signing.example.com:8443' }, 'cannot have a port'], [{ ADDRESS: 'https://signing.example.com/path' }, 'nothing after the name'], [{ WAY: 'other' }, 'WAY must be'],
  [{ PROJECT: 'Name With Spaces' }, 'small letters'], [{ LOCAL_PORT: '70000' }, 'LOCAL_PORT'], [{ LINK_KEY: 'mine' }, 'LINK_KEY is not a setting that can be answered'],
  [{ SMTP_USER: '' }, 'SMTP_USER and SMTP_PASSWORD'], [{ SMTP_FROM: 'nobody' }, 'SMTP_FROM'], [{ OFFICE_FRAME_ORIGINS: 'https://*.example.com' }, 'OFFICE_FRAME_ORIGINS'],
])('refuses a wrong answer %j and never repeats the password', (change, message) => {
  const attempt = () => newSettings(answers(change));
  expect(attempt).toThrow(message);
  try { attempt(); } catch (error) { expect((error as Error).message).not.toContain(password); }
});

it('accepts a port behind another web server', () => {
  const made = newSettings(answers({ ADDRESS: 'https://signing.example.com:8443', WAY: 'behind', LOCAL_PORT: '3001' }));
  expect(made.server.get('OSEDOCSIGN_PORT')).toBe('3001');
  expect(made.server.get('OSEDOCSIGN_ADDRESS')).toBe('https://signing.example.com:8443');
});

it('names the setting and not its value when a file is wrong', () => {
  for (const text of [`SMTP_PASSWORD=${password}\r\n`, `SMTP_PASSWORD=${password}\nSMTP_PASSWORD=x`, password]) {
    let message = '';
    try { parseValues(text, 'service.env'); } catch (error) { message = (error as Error).message; }
    expect(message).toContain('service.env');
    expect(message).not.toContain(password);
  }
});

it('restores on an empty server with the keys of the backup, other database passwords and nothing going out', () => {
  const old = newSettings(answers());
  const input = files('backup', old.service) + files('backup-server', old.server) + 'answer PROJECT=second\nanswer WAY=behind\nanswer LOCAL_PORT=3001\n';
  const made = restoredSettings(input);
  for (const key of ['LINK_KEY', 'WEBHOOK_ENCRYPTION_KEY', 'PROOF_SIGNING_KEY', 'SMTP_PASSWORD', 'BASE_URL']) expect(made.service.get(key)).toBe(old.service.get(key));
  expect(made.service.get('DATABASE_URL')).not.toBe(old.service.get('DATABASE_URL'));
  expect(Object.fromEntries(made.server)).toMatchObject({ OSEDOCSIGN_PROJECT: 'second', OSEDOCSIGN_WAY: 'behind', OSEDOCSIGN_PORT: '3001', OSEDOCSIGN_OUTGOING: 'hold' });
});

it('restores on a server in use with its own database, name and port, whatever the backup says', () => {
  const old = newSettings(answers({ PROJECT: 'old', LOCAL_PORT: '3005' })), here = newSettings(answers({ PROJECT: 'here', LOCAL_PORT: '3001', WAY: 'behind' }));
  const installed = files('service', here.service) + files('admin', here.admin) + files('server', here.server);
  const made = restoredSettings(files('backup', old.service) + files('backup-server', old.server) + installed);
  expect(made.service.get('LINK_KEY')).toBe(old.service.get('LINK_KEY'));
  expect(made.service.get('DATABASE_URL')).toBe(here.service.get('DATABASE_URL'));
  expect(made.admin).toEqual(here.admin);
  expect(Object.fromEntries(made.server)).toMatchObject({ OSEDOCSIGN_PROJECT: 'here', OSEDOCSIGN_PORT: '3001', OSEDOCSIGN_WAY: 'behind', OSEDOCSIGN_OUTGOING: 'hold' });
  const other = newSettings(answers({ ADDRESS: 'https://other.example.com' }));
  expect(() => restoredSettings(files('backup', other.service) + installed)).toThrow('This backup belongs to https://other.example.com');
});

it('adds an address for the screens, keeps the rest of the file, and refuses a wrong one', () => {
  const text = '# mine\n' + [...newSettings(answers()).service].map(([key, value]) => `${key}=${value}\n`).join('');
  const once = allowFrame(text, 'https://app.example.com/');
  expect(once).toBe(text + 'OFFICE_FRAME_ORIGINS=https://app.example.com\n');
  const twice = allowFrame(once, 'https://other.example.com');
  expect(allowFrame(twice, 'https://app.example.com')).toBe(twice);
  expect(checkService(parseValues(twice, 'service.env')).officeFrameOrigins).toEqual(['https://app.example.com', 'https://other.example.com']);
  for (const wrong of ['app.example.com', 'http://app.example.com', 'https://app.example.com/path', 'https://a.example.com\nLINK_KEY=x']) expect(() => allowFrame(text, wrong)).toThrow('OFFICE_FRAME_ORIGINS');
});
