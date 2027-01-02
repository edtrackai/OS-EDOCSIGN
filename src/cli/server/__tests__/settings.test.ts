import { expect, it } from 'vitest';
import { readConfig } from '../../../config/index.js';
import { allowFrame, checkChange, checkService, formatFiles, newSettings, onlyKnown, parseFiles, parseValues, restoredSettings, type Values } from '../settings.js';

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
  const lines = formatFiles(made).split('\n');
  // The script takes nothing that does not end like this.
  expect(lines.pop()).toBe('complete');
  const again = parseFiles(lines.join('\n'), ['service', 'admin', 'owner', 'server']);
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

it('takes the first company and its manager only together with SIGN_IN, and keeps them out of the settings', () => {
  const first = { COMPANY: 'Example Ltd', MANAGER_EMAIL: 'ada@example.com', MANAGER_NAME: 'Ada' };
  const made = newSettings(answers({ SIGN_IN: 'email', ...first }));
  expect(made.service.get('SIGN_IN')).toBe('email');
  expect(formatFiles(made)).not.toMatch(/Ada|ada@|Example Ltd/);
  expect(newSettings(answers({ SIGN_IN: 'email', ...first, PRODUCT: 'My product' })).service.has('PRODUCT')).toBe(false);
  expect(newSettings(answers({ SIGN_IN: '', COMPANY: '', MANAGER_EMAIL: '', MANAGER_NAME: '' })).service.has('SIGN_IN')).toBe(false);
  for (const [change, message] of [[{ ...first }, 'need SIGN_IN=email'], [{ SIGN_IN: 'yes' }, 'SIGN_IN must be email'], [{ SIGN_IN: 'email', ...first, COMPANY: '' }, 'COMPANY must'], [{ SIGN_IN: 'email', ...first, MANAGER_EMAIL: 'ada' }, 'MANAGER_EMAIL must'],
    [{ SIGN_IN: 'email', ...first, PRODUCT: ' example LTD ' }, 'COMPANY and PRODUCT need different names'], [{ SIGN_IN: 'email', ...first, MANAGER_NAME: ' ' }, 'MANAGER_NAME must'], [{ SIGN_IN: 'email', ADDRESS: 'https://203.0.113.7:8443', WAY: 'behind' }, 'SIGN_IN needs a host name']] as [Record<string, string>, string][])
    expect(() => newSettings(answers(change)), message).toThrow(message);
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

it('takes only the names of the service from a backup, and says which others there are', () => {
  const old = newSettings(answers()), backup = files('backup', old.service), server = files('backup-server', old.server);
  expect(restoredSettings(backup + 'backup PROOF_RETIRED_PUBLIC_KEYS=\nbackup PDF_TIMESTAMP_URL=\n' + server).service.get('LINK_KEY')).toBe(old.service.get('LINK_KEY'));
  for (const name of ['NODE_OPTIONS', 'NODE_EXTRA_CA_CERTS', 'NODE_TLS_REJECT_UNAUTHORIZED', 'ADMIN_DATABASE_URL', 'POSTGRES_PASSWORD', 'PGPASSWORD', 'HTTPS_PROXY', 'LD_PRELOAD', 'PATH', 'PDF_OTHER'])
    expect(() => restoredSettings(`${backup}backup ${name}=--import=data:text/javascript,1\n${server}`)).toThrow(new RegExp(`This backup has settings that do not belong there: ${name}$`));
  expect(() => restoredSettings(`${backup}${server}backup-server COMPOSE_FILE=/tmp/x\n`)).toThrow('COMPOSE_FILE');
  for (const values of [new Map([['NODE_OPTIONS', 'x']]), new Map([['OSEDOCSIGN_PROJECT', 'x']])]) expect(() => onlyKnown(values, 'service.env')).toThrow('service.env has settings');
  expect(() => allowFrame('NODE_OPTIONS=x\n', 'https://app.example.com')).toThrow('NODE_OPTIONS');
});

it('gives a backup only the owner of the tables, with a password that is written in an address as it is', () => {
  const made = newSettings(answers()), { username, password } = new URL(made.admin.get('ADMIN_DATABASE_URL')!);
  expect(Object.fromEntries(made.owner)).toEqual({ PGUSER: username, PGPASSWORD: password });
  expect(username).toBe('osedocsign_migrator');
  expect(password).toMatch(/^[0-9a-f]{48}$/);
  expect(formatFiles(made)).not.toMatch(/^(?:owner|service|server) .*POSTGRES_PASSWORD/m);
  expect([...made.owner.values(), ...made.service.values()]).not.toContain(made.admin.get('POSTGRES_PASSWORD'));
  const admin = new Map(made.admin).set('ADMIN_DATABASE_URL', 'postgres://osedocsign_migrator:a%40b@db:5432/osedocsign');
  const input = files('backup', made.service) + files('service', made.service) + files('server', made.server);
  expect(restoredSettings(input + files('admin', made.admin)).owner).toEqual(made.owner);
  expect(() => restoredSettings(input + files('admin', admin))).toThrow('only have letters and digits');
});

it('uses changed settings only when the containers and every later backup can work with them', () => {
  const made = newSettings(answers()), before = files('before', made.service);
  const change = (values: Record<string, string>) => checkChange(before + files('service', new Map([...made.service, ...Object.entries(values)])));
  expect(change({})).toEqual({ keys: false });
  expect(change({ ACCOUNT_EMAILS_PER_DAY: '5' })).toEqual({ keys: false });
  expect(change({ PROOF_RETIRED_PUBLIC_KEYS: '' })).toEqual({ keys: false });
  expect(change({ LINK_KEY: newSettings(answers()).service.get('LINK_KEY')! })).toEqual({ keys: true });
  expect(() => change({ BASE_URL: 'https://other.example.com' })).toThrow('The address must stay https://signing.example.com');
  for (const [key, value] of Object.entries({ PORT: '4000', LISTEN_HOST: '127.0.0.1', TRUST_PROXY: '2', DATABASE_URL: 'postgres://a:b@db:5432/other', DATABASE_ALLOW_INSECURE: 'false' }))
    expect(() => change({ [key]: value })).toThrow(key);
  expect(() => change({ NODE_OPTIONS: 'x' })).toThrow('NODE_OPTIONS');
  expect(() => change({ SMTP_FROM: 'nobody' })).toThrow('SMTP_FROM');
  expect(() => checkChange(before)).toThrow();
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
