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
