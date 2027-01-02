#!/usr/bin/env bash
# Reminders, the logo and the colour through a backup and a restore. A held service makes no jobs of reminders that are due,
# so they must be counted and shown all the same before somebody lets them go out.
# shellcheck source-path=SCRIPTDIR source=lib.sh
. "$(dirname "$0")/lib.sh"
install_first
product_key 'My product' look:manage
sql() { docker exec "$(docker ps --quiet --filter label=com.docker.compose.service=db)" psql -U postgres -d osedocsign -Atc "$1"; }
picture() { sql 'SELECT md5(logo) FROM esign.looks WHERE logo IS NOT NULL'; }
arrive() { # NUMBER of emails to the person who does not sign
  for _ in $(seq 1 90); do if [ "$(mails slow@example.com)" = "$1" ]; then return; fi; sleep 1; done
  wrong "there are $(mails slow@example.com) emails and not $1"
}
client look '#174a80'
client sign first
client remind slow
everything_sent
# Names that nobody can see are refused today. Whoever has one from earlier must still get everything back.
sql "UPDATE esign.requests SET data=jsonb_set(jsonb_set(jsonb_set(data,'{request,senderName}',n),'{request,title}',n),'{request,signers,0,name}',n)
  FROM (SELECT to_jsonb(chr(12644)) AS n) x WHERE data->'request'->>'title'='Document first'" | grep -x 'UPDATE 1'
sql "UPDATE esign.accounts SET data=jsonb_set(data,'{name}',to_jsonb(chr(12644))) WHERE data->>'name'='My product'" | grep -x 'UPDATE 1'
before=$(picture)
[ -n "$before" ]
# Nobody waits two days here: the reminder is due in 45 seconds, and the backup is made before.
sql "UPDATE esign.requests SET data=jsonb_set(jsonb_set(data,'{remindAt}',t),'{signerSecrets,0,reminder,nextAt}',t)
  FROM (SELECT to_jsonb(to_char(now() AT TIME ZONE 'UTC'+interval '45 seconds','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"')) AS t) x WHERE data->>'remindAt' IS NOT NULL" | grep -x 'UPDATE 1'
backup=$(server backup | sed -n 's/^Backup: //p')
[ "$(mails slow@example.com)" = 1 ] || wrong 'the reminder left before the backup was made'
arrive 2
client look '#aa0000'
[ "$(picture)" != "$before" ]

step 'Go back to the backup'
server restore "$backup" --confirm "$address" | tee "$space/said"
grep -A 1 'The logo and the colour of these accounts will be as they were' "$space/said" | grep 'Customer Ltd'
client look-is '#174a80'
[ "$(picture)" = "$before" ] || wrong 'the logo is another one'
client same first
server status | grep '^Up to 1 email, ' || wrong 'the reminder that is due is not counted'
refuses 'reminder to slow@example.com: Document slow' server send-waiting --confirm no
sleep 40
[ "$(mails slow@example.com)" = 2 ] || wrong 'a reminder left the restored service'
server send-waiting --confirm 'the old server is off'
arrive 3
sleep 40
[ "$(mails slow@example.com)" = 3 ] || wrong 'the reminder left twice'
server status | grep '^0 emails, '
server products | grep key_

step 'Reminders that can no longer go out, and one whose job was made twice'
reminded() { curl --fail --silent 'http://127.0.0.1:8025/api/v1/messages?limit=500' | jq --arg to "$1@example.com" '[.messages[]|select(.To[0].Address==$to and (.Subject|startswith("Reminder:")))]|length'; }
at() { echo "to_jsonb(to_char(now() AT TIME ZONE 'UTC'+interval '$1','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"'))"; }
change() { sql "UPDATE esign.requests SET data=$2 WHERE data->'request'->>'title'='Document $1'" | grep -x 'UPDATE 1'; }
logo_table() { sql "SELECT relacl,relrowsecurity,relforcerowsecurity,relowner::regrole FROM pg_class WHERE oid='esign.looks'::regclass; SELECT policyname,cmd,qual,with_check FROM pg_policies WHERE tablename='looks'"; }
for name in over quiet signed twice; do client remind "$name"; done
everything_sent
docker stop osedocsign-app-1 >/dev/null
due=$(sql "SELECT $(at '-1 hour')")
for name in over quiet signed twice; do change "$name" "jsonb_set(jsonb_set(data,'{remindAt}','$due'),'{signerSecrets,0,reminder,nextAt}','$due')"; done
change over "jsonb_set(data,'{request,expiresAt}',$(at '-10 minutes'))"
change quiet "jsonb_set(data,'{request,expiresAt}',$(at '6 hours'))"
for copy in one two; do
  sql "INSERT INTO esign.jobs(account_id,id,data,due) SELECT account_id,'job_$copy',jsonb_build_object('kind','remind_signer','accountId',account_id,'requestId',id,
    'signerId',data->'signerSecrets'->0->>'signerId','linkGeneration',(data->'signerSecrets'->0->>'linkGeneration')::int,'number',1,'dueAt',data->>'remindAt'),now()
    FROM esign.requests WHERE data->'request'->>'title'='Document twice'" | grep -x 'INSERT 0 1'
done
logo_table >"$space/logo-table"
late=$(server backup | sed -n 's/^Backup: //p')
server restore "$late" --confirm "$address" >/dev/null
logo_table | diff "$space/logo-table" - || wrong 'the table of the logos has other rights now'
client only-sign signed
if server send-waiting --confirm no >"$space/said" 2>&1; then wrong 'it was accepted'; fi
grep '^Up to 1 email, ' "$space/said"
[ "$(grep -o '  reminder to .*' "$space/said")" = '  reminder to twice@example.com: Document twice' ] || { cat "$space/said"; wrong 'the list is not right'; }
server send-waiting --confirm 'the old server is off' >/dev/null
for _ in $(seq 1 60); do if [ "$(reminded twice)" = 1 ]; then break; fi; sleep 1; done
sleep 40
[ "$(for name in over quiet signed twice; do reminded "$name"; done | tr '\n' ' ')" = '0 0 0 1 ' ] || wrong 'a reminder left that must not, or not once'

step 'The same backup on an empty server'
cp "$backup" "$space/kept.backup"
lose_server osedocsign
mv "$folder" "$space/lost"
override "$folder"
first restore "$space/kept.backup" --local
client look-is '#174a80'
[ "$(picture)" = "$before" ] || wrong 'the logo is another one'
server status | grep '^Up to 1 email, '
client same first
no_foreign_tools
