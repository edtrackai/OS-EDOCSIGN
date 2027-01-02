#!/usr/bin/env bash
# Somebody changes the settings by hand, also wrongly. Every backup that says that it is complete can be restored.
# shellcheck source-path=SCRIPTDIR source=lib.sh
. "$(dirname "$0")/lib.sh"
install_first
client sign first
file=$folder/settings/service.env
set_to() { # KEY VALUE
  sed -i "/^$1=/d" "$file"
  printf '%s=%s\n' "$1" "$2" >>"$file"
}
# Makes a manual backup and lets the daily one come, and checks both as a restore would.
good_backups() {
  local daily manual
  manual=$(server backup | sed -n 's/^Backup: //p')
  server check-backup "$manual" | grep 'The backup is good' || wrong 'a backup that said it was complete cannot be restored'
  daily_again
  timeout 120 bash -c "until ls '$folder'/backups/daily-*.backup 2>/dev/null; do sleep 1; done"
  daily=$(ls "$folder"/backups/daily-*.backup)
  server check-backup "$daily" | grep 'The backup is good' || wrong 'the daily backup cannot be restored'
  tar -xOf "$daily" service.env >"$space/in-daily"
  tar -xOf "$manual" service.env | cmp - "$space/in-daily" || wrong 'the two backups have other settings'
}

step 'A change that is refused'
cp "$file" "$space/good"
for change in 'SMTP_FROM nobody' 'NODE_OPTIONS --import=data:text/javascript,1' 'PORT 4000' 'TRUST_PROXY false' 'BASE_URL https://other.example.com' 'LINK_KEY short'; do
  cp "$space/good" "$file"
  read -r key value <<<"$change"
  set_to "$key" "$value"
  refuses "$key\|The address must stay" server apply
done
echo 'no setting' >>"$file"
refuses 'not KEY=value' server apply
server status 2>&1 | grep 'HAS CHANGES THAT ARE REFUSED'
server backup 2>&1 | grep 'HAS CHANGES THAT ARE REFUSED'
refuses 'changes that are not in use yet' server allow https://app.example.com
good_backups
cmp "$space/in-daily" "$space/good" || wrong 'the refused settings are in the backup'
# It is not used by another command either.
server stop
server start
client same first
cp "$space/good" "$file"
if server status 2>&1 | grep 'HAS CHANGES'; then wrong 'there are no changes'; fi

step 'A change that was not applied, and one that was'
set_to ACCOUNT_EMAILS_PER_DAY 77
server status 2>&1 | grep 'HAS CHANGES THAT ARE NOT IN USE'
server apply
good_backups
grep -x ACCOUNT_EMAILS_PER_DAY=77 "$space/in-daily"
server allow https://app.example.com
good_backups
grep -x OFFICE_FRAME_ORIGINS=https://app.example.com "$space/in-daily" || wrong 'the daily backup still has the settings from before'

step 'Settings with which the service does not start'
cp "$file" "$space/good"
set_to ACCOUNT_EMAILS_PER_DAY 78
real=$(command -v docker)
cat >"$space/tools/docker" <<SH
#!/bin/bash
if [ -e "$space/once" ] && [[ "\$*" == *'up --detach'* ]]; then rm "$space/once"; echo 'It failed on purpose' >&2; exit 1; fi
exec "$real" "\$@"
SH
chmod 755 "$space/tools/docker"
: >"$space/once"
refuses 'goes on with the ones from before' server apply
rm "$space/tools/docker"
[ ! -e "$space/once" ] || wrong 'the start did not fail'
docker exec "$(docker ps --quiet --filter label=com.docker.compose.service=app)" printenv ACCOUNT_EMAILS_PER_DAY | grep -x 77
server status 2>&1 | grep 'HAS CHANGES THAT ARE NOT IN USE'
good_backups
cmp "$space/in-daily" "$space/good" || wrong 'the settings that did not work are in the backup'
client same first
cp "$space/good" "$file"

step 'New keys'
set_to PROOF_SIGNING_KEY "$(openssl rand -base64 32)"
refuses 'do not fit to the documents' server apply
client same first
good_backups
cmp "$space/in-daily" "$space/good" || wrong 'the refused key is in the backup'
public=$(NODE_EXTRA_CA_CERTS=$folder/local-authority.crt node -e "fetch('$address/.well-known/esign-proof-keys.json').then(a=>a.json()).then(a=>console.log(a.keys[0].publicKey??a.keys[0].x))")
set_to PROOF_RETIRED_PUBLIC_KEYS "$public"
server apply
good_backups
# As the guide says it for a key that somebody else may have.
set_to PROOF_RETIRED_PUBLIC_KEYS ''
set_to PROOF_COMPROMISED_PUBLIC_KEYS "[{\"publicKey\":\"$public\",\"compromisedAt\":\"$(date -u +%Y-%m-%dT%H:%M:%SZ)\"}]"
server apply
set_to LINK_KEY "$(openssl rand -base64 32)"
server apply | grep 'operator reissue-links'
good_backups
server operator reissue-links
good_backups
set_to WEBHOOK_ENCRYPTION_KEY "$(openssl rand -base64 32)"
server apply
good_backups
client sign second

step 'Two backups at once, and a command that is cut off before the service starts again'
server backup >"$space/one" 2>&1 & other=$!
server backup >"$space/two" 2>&1 || true
wait "$other" || true
# One waits for the other or is refused, and what is there is good.
grep -l '^Backup: ' "$space/one" "$space/two"
if grep -v -e '^FAILED in line' -e '^Backup: ' -e 'It was read again' -e 'Make one for another' -e 'Another command is working' "$space/one" "$space/two" | grep .; then wrong 'one of them had another problem'; fi
set_to ACCOUNT_EMAILS_PER_DAY 79
cat >"$space/tools/docker" <<SH
#!/bin/bash
if [ -e "$space/once" ] && [[ "\$*" == *'up --detach'* ]]; then rm "$space/once"; kill -KILL -- "-\$(ps -o pgid= \$\$ | tr -d ' ')"; fi
exec "$real" "\$@"
SH
chmod 755 "$space/tools/docker"
: >"$space/once"
if PATH="$space/tools:$PATH" setsid --wait bash "$folder/osedocsign" apply </dev/null >/dev/null 2>&1; then wrong 'it was not cut off'; fi
rm "$space/tools/docker"
server start
in_use=$(sed -n 's/^ACCOUNT_EMAILS_PER_DAY=//p' "$folder/settings/accepted.env")
[ "$(docker exec osedocsign-app-1 printenv ACCOUNT_EMAILS_PER_DAY)" = "$in_use" ] || wrong 'the service has other settings than the backups'
good_backups
grep -x "ACCOUNT_EMAILS_PER_DAY=$in_use" "$space/in-daily"
server apply
client same second

step 'New passwords for the database'
cp -R "$folder/settings" "$space/old-passwords"
value() { sed -n "s/^$1=//p" "$2"; }
echo '# a note of the operator' >>"$file"
set_to ACCOUNT_EMAILS_PER_DAY 81
# Cut off after the files are new and before the database is.
cat >"$space/tools/docker" <<SH
#!/bin/bash
if [ -e "$space/once" ] && [[ "\$*" == *'exec -T db psql'* ]]; then rm "$space/once"; echo 'It failed on purpose' >&2; exit 1; fi
exec "$real" "\$@"
SH
chmod 755 "$space/tools/docker"
: >"$space/once"
refuses 'Run the same command again' server new-passwords
rm "$space/tools/docker"
server new-passwords
grep -x '# a note of the operator' "$file"
grep -x ACCOUNT_EMAILS_PER_DAY=81 "$file"
client same second
client sign third
enters() { # ADDRESS: whether a program of the service can sign in with it
  docker run --rm -i --network osedocsign_inside postgres:16-trixie bash -c 'read -r address; psql -XAtqc "SELECT 1" "$address"' <<<"$1" 2>&1
}
for name in DATABASE_URL:service ADMIN_DATABASE_URL:admin; do
  [ "$(enters "$(value "${name%:*}" "$folder/settings/${name#*:}.env")")" = 1 ] || wrong "the new ${name%:*} does not work"
  enters "$(value "${name%:*}" "$space/old-passwords/${name#*:}.env")" >"$space/said" && wrong "the old ${name%:*} still works"
  grep 'password authentication failed' "$space/said"
done
[ "$(enters "postgres://postgres:$(value POSTGRES_PASSWORD "$folder/settings/admin.env")@db/postgres")" = 1 ] || wrong 'the new administrator does not work'
enters "postgres://postgres:$(value POSTGRES_PASSWORD "$space/old-passwords/admin.env")@db/postgres" >"$space/said" && wrong 'the old administrator still works'
server apply
good_backups

step 'The image of PostgreSQL came with other sorting rules'
if server status 2>&1 | grep 'SORTING RULES'; then wrong 'nothing changed yet'; fi
docker exec osedocsign-db-1 psql -q -U postgres -c "UPDATE pg_database SET datcollversion='1.0' WHERE datcollversion IS NOT NULL"
server status 2>&1 | grep 'THE SORTING RULES CHANGED'
backup=$(server backup | sed -n 's/^Backup: //p')
server restore "$backup" --confirm "$address"
if server status 2>&1 | grep 'SORTING RULES'; then wrong 'the restored database has the old rules'; fi
client same second
no_foreign_tools
