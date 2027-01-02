# Operator procedures

Run these commands in the repository directory after the direct Node setup in
[README.md](../README.md). Use test data first. The private `.env` contains the
restricted database connection and service keys. The file `.env.admin` contains only the
migration/administrative database connection. Keep both outside version control
and restrict access. Replace the sample IDs and reasons with your own values.

## Start, stop and commands

```sh
node --env-file=.env dist/index.js --help
node --env-file=.env --env-file=.env.admin dist/index.js migrate
node --env-file=.env dist/index.js serve
```

Keep `serve` running in its own terminal; use a second terminal for the client and other commands unless a maintenance step says to stop it. Send SIGTERM or press Ctrl+C in the service terminal to stop it. Wait for the
process to exit before maintenance. The service waits for active work up to its
shutdown deadline.

Create an account and a scoped key.

```sh
account_id=$(node --env-file=.env dist/index.js create-account "Test account")
key_result=$(node --env-file=.env dist/index.js create-key "$account_id" "Test key" documents:write,documents:read,requests:write,requests:read,webhooks:manage)
key_id=$(printf '%s' "$key_result" | node -e 'console.log(JSON.parse(require("node:fs").readFileSync(0,"utf8")).apiKeyId)')
API_KEY=$(printf '%s' "$key_result" | node -e 'console.log(JSON.parse(require("node:fs").readFileSync(0,"utf8")).plaintext)')
unset key_result
export API_KEY
```

Retain the key ID alongside the secret. To replace a key, create a second key
with the needed scopes, configure your client to use the new plaintext, check
it works, and revoke the old ID.

```sh
node --env-file=.env dist/index.js revoke-key "$account_id" "$key_id"
```

A key with the scope `accounts:manage` serves a whole product: it makes an account for each of the product's
customers and works in all of them, so protect it like a master key. Make one account per product for it, and
never give two products the same one. The customers belong to that account and not to the key, so a new key made in the same
account reaches the same customers. **If such a key leaks,** revoke it at once. That ends every open office session
it opened, for all customers, and refuses calls that are still being sent. Then make a new key in the same account,
and check the webhooks and the recent requests of every customer: delete a webhook that you do not know, because it
stays when the key is gone, and cancel requests that nobody in the company made. If the key had `templates:write`,
also open the templates that were saved since then and look at their PDF: put away or correct what nobody in the company changed. Commands that need a customer's own account
ID, such as `delete-request`, take the `id` that `PUT /v1/accounts/{accountReference}` returns. It is also on each certificate.

The optional final argument to create-key is an expiry date in YYYY-MM-DD format.
A revoked or expired key is refused immediately.

## Local webhook verification

The service requires a public HTTPS webhook address in production. To test the
real worker's signature and the example receiver without a public recipient, run
the isolated integration test against a PostgreSQL test administrator connection.
It creates and removes its own test database and role, substitutes a local mail
and webhook transport and verifies actual signed deliveries over HTTP.

```sh
export TEST_DATABASE_URL='postgres://postgres:password@127.0.0.1:5432/postgres'
pnpm exec vitest run src/http/__tests__/release-webhook-receiver.test.ts
unset TEST_DATABASE_URL
```

Replace the URL with your test administrator connection. Do not use a production
database for the test.

## Proof verification and key changes

The direct Node demo saves four PDFs and the detached proof under `dist/demo`.
Retrieve the current trusted HTTPS key list again before verifying, as key compromise reports can change. For a disposable local trial use the loopback service; in production replace the URL with the known HTTPS origin:

```sh
curl --fail --silent --show-error http://localhost:3000/.well-known/esign-proof-keys.json > dist/demo/keys.json
```

```sh
node examples/outside-client/proof.mjs dist/demo/proof.json dist/demo/keys.json dist/demo/sealed.pdf dist/demo/certificate.pdf
node dist/cli/index.js verify dist/demo/sealed.pdf dist/demo/certificate.pdf dist/demo/proof.json dist/demo/keys.json
```

Both return exit code 0 for verification, 1 for a mismatch or invalid input, and 2 if the files match under a compromised key. Both check the supplied sealed PDF and certificate; the proof also carries the original and presented hashes. See the README for compromise handling. The demo also checks the
proof payload against the hashes of the original and presented PDFs.

To rotate the private proof seed, save the current public key and every prior
retired public key. Stop all instances, generate a new independent 32-byte
base64 seed with `openssl rand -base64 32`, set `PROOF_SIGNING_KEY` to that
value and set `PROOF_RETIRED_PUBLIC_KEYS` to the comma-separated raw base64url
public keys you retained (without spaces). Restart and check
`/.well-known/esign-proof-keys.json`. The new key is active and prior keys are
retired and remain available to verify existing proofs. Keep the compromised-key list as well; never move compromised keys back into the retired list.

To replace a compromised signing-link key, stop all service instances, generate
a new independent base64 key, replace `LINK_KEY` in .env, then run:

```sh
node --env-file=.env dist/cli/index.js reissue-links
node --env-file=.env dist/index.js serve
```

Active signing invitations and unexpired completed-file links are queued for reissue by email. Placement sessions and outcome-only signing links are revoked. Placement sessions need new links.

For normal webhook secret rotation, call the endpoint's rotate-secret route
and safely install the returned secret in the receiver. The previous readable secret remains valid for 24 hours unless you send `{"revokePrevious":true}`. Allow both secrets in your receiver during an ordinary rotation, then remove the old secret after the overlap. A second ordinary rotation during the overlap is refused. For example, after retaining the endpoint ID from registration:

```sh
rotation_result=$(curl --fail --show-error --silent -X POST "http://localhost:3000/v1/webhook-endpoints/$endpoint_id/rotate-secret" \
  -H "Authorization: Bearer $API_KEY" -H 'Content-Type: application/json' \
  -d '{"revokePrevious":true}')
WEBHOOK_SECRET=$(printf '%s' "$rotation_result" | node -e 'console.log(JSON.parse(require("node:fs").readFileSync(0,"utf8")).secret)')
unset rotation_result
export WEBHOOK_SECRET
```

Keep the returned secret private and update the receiver. If the webhook
encryption key is compromised or lost, stop the service, replace
`WEBHOOK_ENCRYPTION_KEY`, restart and rotate every endpoint with immediate
revocation. Previously initiated HTTP deliveries cannot be recalled.

## Failed jobs

Inspect the service logs for `job_failed` and correct the cause. The retry
command makes all permanently failed jobs due again.

```sh
node --env-file=.env dist/index.js retry-failed
```

If a request has a permanent finishing failure and you decide to end it
instead, supply the account ID, request ID and reason.

```sh
node --env-file=.env dist/cli/index.js end-failed "$account_id" "$request_id" "Reason for ending the failed request"
```

The request must be completing with a permanently failed finalisation job. The command voids it, releases its storage reservation, records the reason and queues notices to people who may have been contacted. Send a new request if necessary.

## Deletion

Stop the service and ensure the record is eligible for permanent deletion.
A request must be terminal (completed, declined, voided or expired). A document
can be deleted only when no request references it. The reason is recorded.
Review retention obligations and ensure you have any necessary backup first.

```sh
node --env-file=.env --env-file=.env.admin dist/cli/index.js delete-request "$account_id" "$request_id" "Reason for deletion"
node --env-file=.env --env-file=.env.admin dist/cli/index.js delete-document "$account_id" "$document_id" "Reason for deletion"
```

Deletion refuses while outcome notices are waiting or failed. Wait for delivery or retry failed jobs. To override, append `--without-notices` and review the count of people who may miss a notice before confirming. Type the exact record ID when each command prompts you. The request deletion
erases its evidence, request-specific files and associated jobs. The document
deletion erases the original and presented files as well as its record.
When the request was made by filling in a template, its PDF holds the texts that were filled in. Nobody uploaded that PDF, so
`delete-request` also deletes it, unless another request uses it. A draft that was corrected stays as a cancelled request with
its own PDF and texts. To erase what was filled in, delete those requests too.
Your users' software can open the office screens with names and texts from its own record. They wait in the session and are
erased when the draft is made or the session is ended, and otherwise with the whole session after about a day. Both commands also erase everything that is waiting
in the account at that moment; whoever has such a link open gets the list of documents, and can press the button again.
`delete-document` refuses while a request uses the PDF, and for good once any version of a template uses it, also when that
template was put away: versions of a template are permanent.
Copies already delivered to third parties or held in backups remain subject
to your retention and erasure processes.

## Backup and restore

Stop the service for this simple maintenance procedure. The migration role
owns the schema and has row-security bypass for a complete backup. Load its
connection privately and create a PostgreSQL custom-format dump. For remote PostgreSQL include `sslmode=verify-full` in the backup and restore connection URLs and configure a trusted certificate; the standalone PostgreSQL tools use their own TLS settings.

```sh
umask 077
ADMIN_DATABASE_URL=$(node --env-file=.env.admin -p 'process.env.ADMIN_DATABASE_URL')
mkdir -p ../osedocsign-backups
chmod 700 ../osedocsign-backups
backup_file="../osedocsign-backups/osedocsign-$(date -u +%Y%m%dT%H%M%SZ).dump"
pg_dump --format=custom --file="$backup_file" "$ADMIN_DATABASE_URL"
unset ADMIN_DATABASE_URL
```

Back up service keys, retired public keys and database role configuration
separately and securely. PostgreSQL database dumps do not contain role login
passwords. Keep encrypted copies off-site.

Test the restore in a separate database owned by the migration role. Provision
the same role names (with fresh passwords if necessary) before restoring the
dump. Do not restore over a live database. For example, using psql as a database
administrator, create an empty database:

```sql
CREATE DATABASE osedocsign_restore OWNER osedocsign_migrator;
```

Set `RESTORE_ADMIN_DATABASE_URL` to the migration role connection for the new database (the database name in the URL must be `osedocsign_restore`) and `backup_file` to the actual dump path. Then run:

```sh
pg_restore --exit-on-error --dbname="$RESTORE_ADMIN_DATABASE_URL" "$backup_file"
```

Use a separate private `.env.restore` with the restricted `DATABASE_URL` for the restored database and the original service keys. Store the restored migration connection separately in `.env.restore.admin`, containing only `ADMIN_DATABASE_URL`.
Set a different `PORT` and matching loopback `BASE_URL` in `.env.restore` for the isolated trial. Before starting it, isolate mail and webhook delivery from real recipients (restored pending jobs may send emails or webhooks). Test migration, then start with the restricted database connection:

```sh
node --env-file=.env.restore --env-file=.env.restore.admin dist/index.js migrate
node --env-file=.env.restore dist/index.js serve
```

Verify a known completed request and its downloaded file hashes using the original account's key and the restored service URL. Stop the restored service when done. Preserve compromised public keys, the link key, webhook encryption key and proof seed along with any retired keys.

## Upgrade

Stop all old instances, make and test a backup, then obtain the new release. An old
instance left running does not know the new rules and must not use the upgraded database.
Run `pnpm install --frozen-lockfile`, `pnpm build` and the documented migration
command using the private administrative connection. Restart with the restricted
application role and check `/readyz`, a sample signing, and file verification.
Version 0.1.0 uses database version 3, versions 0.2.0 and 0.2.1 use version 4, version
0.3.0 uses version 5, and versions 0.4.0 to 0.6.0 use version 6. The migration keeps all documents, requests, signatures and evidence, and runs as one
step: it either finishes or changes nothing.
An empty or outdated schema will be refused at startup. If the upgrade fails,
restore the pre-upgrade backup into a separate database before using the earlier
release. Do not attempt to downgrade a migrated live schema.
Version 0.4.0 starts with the database of 0.5.0, but it knows nothing of blanks and would send the form without the texts.
Do not go back to it once a template has blanks.
Version 0.5.0 starts with it too. It refuses the calls behind a "Send for signing" button (`start`), and everything that was made with them stays.
Going back to 0.5.0 after 0.6.0 was used has three more effects. The names and texts that were prepared for a session stay after it has ended,
until the daily clean-up removes the session. `delete-request` does not clear the ones that are still waiting, so wait a day before you rely on it. And when
somebody corrects such a document in 0.5.0, the button shows the cancelled draft once 0.6.0 runs again; **Make it again** works from there.
