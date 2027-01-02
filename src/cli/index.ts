import { createInterface } from 'node:readline/promises';
import pg from 'pg';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { databaseConnection, eraseAfterDays } from '../config/index.js';
import { showCode } from '../sign-in/codes.js';
import { ApiScopeSchema, EsignError, idSchema, LIMITS, MemberInputSchema, OfficeRoleSchema, VoidRequestSchema, SaveAccountSchema, type ApiKeyService, type Clock, type MemberService, type OfficeRole, type SystemStore } from '../contract/index.js';

export const usage = 'Usage: osedocsign [serve [--outgoing-work=send|hold] | migrate | retry-failed | create-account NAME | create-key ACCOUNT_ID LABEL SCOPE[,SCOPE...] [YYYY-MM-DD] | revoke-key ACCOUNT_ID KEY_ID | person list ACCOUNT_ID | person add ACCOUNT_ID EMAIL NAME sender|manager | person remove ACCOUNT_ID EMAIL | person new-device ACCOUNT_ID EMAIL]';
export class CommandError extends Error {}

export function validateCommand(args: string[]) {
  const [command = 'serve', ...values] = args;
  if (command === 'person') { validatePerson(values); return command; }
  const counts: Record<string, number> = { serve: 0, migrate: 0, 'retry-failed': 0, '--help': 0, '-h': 0, 'create-account': 1, 'create-key': 3, 'revoke-key': 2 };
  if (command === 'serve' && values.length === 1 && /^--outgoing-work=(?:send|hold)$/.test(values[0]!)) return command;
  if (!Object.hasOwn(counts, command) || (values.length !== counts[command] && !(command === 'create-key' && values.length === 4))) throw new CommandError(usage);
  const label = z.string().trim().min(1).max(200);
  if (command === 'create-account' && !SaveAccountSchema.safeParse({ name: values[0] }).success) throw new CommandError('Account name must contain 1 to 200 characters on one line, and at least one that can be seen');
  if (command === 'create-key' || command === 'revoke-key') {
    if (!idSchema('account').safeParse(values[0]).success) throw new CommandError('Invalid account ID');
  }
  if (command === 'create-key') {
    if (!label.safeParse(values[1]).success) throw new CommandError('Key label must contain 1 to 200 characters');
    if (values[3] !== undefined && !z.iso.date().safeParse(values[3]).success) throw new CommandError('Expiry date must be YYYY-MM-DD');
    if (!z.array(ApiScopeSchema).min(1).safeParse(values[2]?.split(',')).success)
      throw new CommandError(`Unknown API scope. Allowed scopes: ${ApiScopeSchema.options.join(', ')}`);
  }
  if (command === 'revoke-key' && !idSchema('apiKey').safeParse(values[1]).success) throw new CommandError('Invalid API key ID');
  return command;
}

function validatePerson([action, accountId, email, name, role, ...rest]: string[]) {
  const counts: Record<string, number> = { list: 2, add: 5, remove: 3, 'new-device': 3 };
  const given = [action, accountId, email, name, role].filter(value => value !== undefined).length + rest.length;
  if (action === undefined || !Object.hasOwn(counts, action) || given !== counts[action]) throw new CommandError(usage);
  if (!idSchema('account').safeParse(accountId).success) throw new CommandError('Invalid account ID');
  if (action !== 'list' && !MemberInputSchema.shape.email.safeParse(email).success) throw new CommandError('Invalid email address');
  if (action !== 'add') return;
  if (!MemberInputSchema.shape.name.safeParse(name).success) throw new CommandError('The name must contain 1 to 200 characters on one line, and at least one that can be seen');
  if (!OfficeRoleSchema.safeParse(role).success) throw new CommandError('Use sender or manager. A manager sees all documents and can add and remove people.');
}

/** People who sign in to the service itself. A setup code is printed here once and is not in any log or email. */
export async function runPersonCommand(args: string[], members: MemberService, signIn: boolean, write: (line: string) => void) {
  validateCommand(args);
  const [, action, accountId, address, name, role] = args as [string, string, string, string, string, OfficeRole], by = { memberId: null, ip: null, userAgent: null };
  const showSetup = (code: string) => {
    write('Setup code: ' + showCode(code));
    write(`It is shown only once and works for ${LIMITS.setupCodeHours} hours. Give it to this person directly or by phone, not by email. They need it once, to set up the device they sign in with.`);
  };
  try {
    const people = await members.list(accountId);
    if (action === 'list') {
      if (!people.length) write('Nobody can sign in to this account.');
      for (const person of people) write([person.email, person.name, person.role, ...(person.role === 'manager' ? [person.devices ? `devices: ${person.devices}` : 'no device yet'] : [])].join('\t'));
    } else if (action === 'add') {
      const { setupCode } = await members.add(accountId, { email: address, name, role }, by);
      write(`Added as ${role}.`);
      if (setupCode) showSetup(setupCode);
    } else {
      const person = people.find(({ email }) => email === MemberInputSchema.shape.email.parse(address));
      if (!person) throw new CommandError('Nobody with this email address can sign in to this account');
      if (action === 'remove') {
        await members.remove(accountId, person.id, by);
        write('Removed and signed out. The documents stay, and managers can see them.');
      } else {
        if (person.role !== 'manager') throw new CommandError('A sender signs in with a code by email and has no device to replace');
        showSetup((await members.newDevice(accountId, person.id, by)).setupCode);
        write('The earlier devices of this person no longer work.');
      }
    }
  } catch (error) {
    if (error instanceof EsignError && error.code === 'not_found') throw new CommandError('There is no account with this ID');
    if (error instanceof EsignError && error.code === 'last_manager') throw new CommandError(error.message + ' If they have to go in any case: take their devices away with person new-device, and then use person remove. After that add another manager.');
    if (error instanceof EsignError && ['member_exists', 'member_limit'].includes(error.code)) throw new CommandError(error.message);
    throw error;
  }
  if (!signIn) write('Nobody can sign in yet, because SIGN_IN is not set to email.');
}

export async function runKeyCommand(args: string[], keys: ApiKeyService, write: (line: string) => void) {
  const command = validateCommand(args);
  const [, first, second, third, expiry] = args;
  switch (command) {
    case 'create-account': {
      const account = await keys.createAccount(first!.trim());
      write(account.id);
      return;
    }
    case 'create-key': {
      const scopes = z.array(ApiScopeSchema).parse(third!.split(','));
      const result = await keys.createKey({ accountId: first!, label: second!.trim(), scopes: [...new Set(scopes)], expiresAt: expiry ? expiry + 'T00:00:00.000Z' : null });
      write(JSON.stringify(result));
      return;
    }
    case 'revoke-key': {
      if (!await keys.revokeKey(first!, second!)) throw new CommandError('Key not found');
      write('Key revoked');
      return;
    }
    default: throw new CommandError(usage);
  }
}


export async function retryFailed(system: Pick<SystemStore, 'retryFailedJobs'>, write: (line: string) => void) {
  const count = await system.retryFailedJobs();
  write(`Made ${count} failed jobs due again.`);
}

// This operator command has its own executable entry point, so it can run without the HTTP service.
export async function endFailedCommand(args:string[],store:Pick<import('../store/index.js').OperatorStore,'endFailedRequest'>,
  clock:Clock,ids:import('../contract/index.js').IdGenerator,write:(line:string)=>void) {
  const [command,accountId,requestId,reason]=args;
  if(command!=='end-failed'||args.length!==4||!idSchema('account').safeParse(accountId).success||
    !idSchema('request').safeParse(requestId).success||!reason||reason.trim().length>480||!VoidRequestSchema.safeParse({reason}).success)
    throw new CommandError('Usage: node dist/cli/index.js end-failed ACCOUNT_ID REQUEST_ID REASON');
  await store.endFailedRequest(accountId!,requestId!,reason.trim(),clock.now().toISOString(),ids);
  write('Failed sealing request ended.');
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const main=async()=>{
    const args=process.argv.slice(2);
    const {isServerCommand,runServerCommand}=await import('./server/index.js');
    if(isServerCommand(args[0])){await runServerCommand(args);return;}
    if(args[0]==='verify'){
      if(args.length!==5)throw new CommandError('Usage: node dist/cli/index.js verify SEALED_PDF CERTIFICATE_PDF PROOF_JSON CURRENT_KEYS_JSON');
      const {verifyFiles,verificationMessage}=await import('./verify.js');
      const result=await verifyFiles(args[1]!,args[2]!,args[3]!,args[4]!);
      console.log(verificationMessage(result));
      if(result.status!=='verified')process.exitCode=result.status==='compromised'?2:1;
      return;
    }
    const {createPostgresStore,deleteRecord,pendingOutcomeNotices,PendingNoticesError}=await import('../store/index.js');
    const {realClock,realIds}=await import('../lifecycle/index.js');
    if(args[0]==='delete-request'||args[0]==='delete-document'||args[0]==='delete-batch'||args[0]==='delete-template'){
      const [command,account,id,reason,option]=args;
      const kind=command==='delete-request'?'request':command==='delete-batch'?'batch':command==='delete-template'?'template':'document';
      if((args.length!==4&&!(args.length===5&&option==='--without-notices'))||!idSchema('account').safeParse(account).success||!idSchema(kind).safeParse(id).success||!VoidRequestSchema.safeParse({reason}).success)
        throw new CommandError('Usage: node dist/cli/index.js delete-request|delete-document|delete-batch|delete-template ACCOUNT_ID ID REASON [--without-notices]');
      let connectionString:string;
      try{connectionString=databaseConnection('ADMIN_DATABASE_URL');}
      catch(error){throw new CommandError((error as Error).message);}
      const admin=new pg.Client({connectionString,connectionTimeoutMillis:10_000});
      await admin.connect();
      try{
        const notices=await pendingOutcomeNotices(admin,account!,kind,id!);
        const count=notices.waiting+notices.failed;
        const override=option==='--without-notices';
        if(count&&!override)throw new PendingNoticesError(notices.waiting,notices.failed);
        if(override)console.log(`Up to ${count} ${count===1?'person':'people'} may not receive an outcome notice (${notices.waiting} waiting, ${notices.failed} failed).`);
        const prompt=createInterface({input:process.stdin,output:process.stdout});
        let confirmation:string;
        try{confirmation=await prompt.question('Type the record ID to confirm permanent deletion: ');}
        finally{prompt.close();}
        if(confirmation!==id)throw new CommandError('Deletion cancelled');
        const kept=await deleteRecord(admin,account!,kind,id!,reason!,confirmation,realClock.now().toISOString(),override,count);
        if(kept)console.log(`${kept} ${kept===1?'PDF':'PDFs'} of the template stayed, because documents were made from ${kept===1?'it':'them'}.`);
      }catch(error){if(error instanceof EsignError&&error.issues)throw new CommandError(error.issues.map(issue=>issue.message).join('\n'));throw error;}
      finally{await admin.end();}
      console.log('Record deleted.');return;
    }
    let connectionString:string;
    try{connectionString=databaseConnection('DATABASE_URL');}
    catch(error){throw new CommandError((error as Error).message);}
    const store=await createPostgresStore(connectionString);
    try{
      const {ACCOUNT_COMMANDS,runAccountCommand}=await import('./accounts.js');
      if((ACCOUNT_COMMANDS as readonly string[]).includes(args[0]!)){
        let settings:{adminUrl:string;eraseAfterDays:number};
        try{settings={adminUrl:args[0]==='closed-accounts'||args.at(-1)==='--again'?databaseConnection('ADMIN_DATABASE_URL'):'',eraseAfterDays:eraseAfterDays()};}
        catch(error){throw new CommandError((error as Error).message);}
        await runAccountCommand(args,{store,clock:realClock,...settings});
      }else if(args[0]==='reissue-links'){
        if(args.length!==1)throw new CommandError('Usage: node dist/cli/index.js reissue-links');
        const encoded=process.env.LINK_KEY??'';
        const key=Buffer.from(encoded,'base64');
        if(key.length!==32||key.toString('base64')!==encoded||new Set(key).size<16)throw new CommandError('LINK_KEY must be the new base64-encoded 32-byte key');
        console.log(`Replaced or revoked ${await store.reissueLinks(key,realClock.now().toISOString(),realIds)} links.`);
      }else await endFailedCommand(args,store,realClock,realIds,console.log);
    }finally{await store.close();}
  };
  main().catch(error=>{console.error(error instanceof CommandError?error.message:'Command failed');process.exitCode=1;});
}
