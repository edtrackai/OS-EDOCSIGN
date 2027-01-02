// What run.mjs and example.mjs both need.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { setTimeout as pause } from 'node:timers/promises';
import { signFromLink } from '../../examples/outside-client/client.mjs';

const { MAIL_URL = 'http://localhost:8025', HOOKS_TLS } = process.env;

export async function until(what, read) {
  for (let i = 0; i < 120; i++) { const found = await read(); if (found) return found; await pause(500); }
  throw new Error('Waited a minute for ' + what);
}

/** Starts a program of another language, in its Docker image when one is named. It can write into `folder`, as the user who runs this. */
export function startProgram(image, run, settings, folder) {
  const named = Object.entries(settings).flatMap(([name, value]) => ['--env', `${name}=${value}`]);
  const command = image ? ['docker', 'run', '--rm', '--interactive', '--init', '--network', 'host', '--volume', process.cwd() + ':/work:ro', ...(folder ? ['--user', `${process.getuid()}:${process.getgid()}`, '--volume', `${process.cwd()}/${folder}:/work/${folder}`] : []), '--workdir', '/work', ...named, image, ...run] : run;
  return spawn(command[0], command.slice(1), { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env: { ...process.env, SIGNING_KEY: '', ...settings } });
}

/** What the service itself sends to https://hooks.example.com. Port 443 and a public name are the only ones it accepts. */
export function receiveHooks(hear) {
  if (!HOOKS_TLS) return;
  createServer({ key: readFileSync(HOOKS_TLS + '/server.key'), cert: readFileSync(HOOKS_TLS + '/server.crt') }, async (req, res) => {
    const body = [];
    for await (const chunk of req) body.push(chunk);
    res.writeHead(await hear(req.url, req.headers, Buffer.concat(body))).end();
  }).listen(443, '11.77.0.1'); // only this address: GitHub's machines can have another program on 127.0.0.2:443
}

/** Signs for the person with this address, with the link from the email. */
export async function sign(requestId, email) {
  const link = await until('the invitation of ' + email, async () => {
    const { messages } = await (await fetch(`${MAIL_URL}/api/v1/search?query=${encodeURIComponent('to:' + email)}`)).json();
    for (const { ID } of messages) {
      const found = (await (await fetch(`${MAIL_URL}/api/v1/message/${ID}`)).json()).Text.match(/https?:\/\/\S+\/sign\/\S+#t=[\w-]+/)?.[0];
      if (found?.includes(requestId)) return found;
    }
  });
  await signFromLink(link);
}
