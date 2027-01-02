#!/usr/bin/env bash
# People sign in to the service itself: installed with it, looked after on the server, and after a restore nobody comes in by what was open before.
# shellcheck source-path=SCRIPTDIR source=lib.sh
. "$(dirname "$0")/lib.sh"
person() { NODE_EXTRA_CA_CERTS=$folder/local-authority.crt BASE_URL=$address SPACE=$space node --dns-result-order=ipv4first "$here/sign-in.mjs" "$@"; }
is() { local expected=$1 said; shift; said=$("$@"); [ "$said" = "$expected" ] || wrong "expected $expected and got $said for: $*"; echo "$said"; }
setup_code() { sed -n 's/^Setup code: //p' "$1"; }

step 'A mistake in the answers, before anything is installed'
echo "127.0.0.1 signing.example.com" | sudo tee -a /etc/hosts >/dev/null
folder=$space/server
start_mail
override "$folder"
answers_for "$space/answers" SIGN_IN=email 'COMPANY=Example Ltd' MANAGER_EMAIL=ada 'MANAGER_NAME=Ada Boss'
refuses 'MANAGER_EMAIL must be an email address' first install --answers "$space/answers" --local
answers_for "$space/answers" SIGN_IN=email 'COMPANY=My Product' MANAGER_EMAIL=ada@example.com 'MANAGER_NAME=Ada Boss' 'PRODUCT=My product'
refuses 'need different names' first install --answers "$space/answers" --local

step 'Install'
answers_for "$space/answers" SIGN_IN=email 'COMPANY=Example Ltd' MANAGER_EMAIL=ada@example.com 'MANAGER_NAME=Ada Boss' 'PRODUCT=My product'
first install --answers "$space/answers" --local | tee "$space/said"
grep 'Ada Boss can add the other people of Example Ltd' "$space/said"
code=$(setup_code "$space/said")
[ ${#code} = 11 ] || wrong 'no setup code was shown'
is '200 DENY' person page
if docker logs osedocsign-app-1 2>&1 | grep -F "$code"; then wrong 'the setup code is in a log'; fi
# Installing again changes nothing, and gives out no second code.
first install --answers "$space/answers" --local >"$space/said"
[ -z "$(setup_code "$space/said")" ] || wrong 'another setup code was given out'
server person list | tee "$space/list"
[ "$(grep -c '@example.com' "$space/list")" = 1 ]
if server products | grep 'Example Ltd'; then wrong 'the company is listed as a product'; fi

step 'People, on the server'
server person add ben@example.com 'Ben Sender' sender
server person add cy@example.com 'Cy Sender' sender
refuses 'can already sign in here' server person add ben@example.com 'Ben' sender
refuses 'Use: person list' server person add ben@example.com
person enter ben@example.com ben
person enter cy@example.com cy
is '201 Ben Sender' person open ben@example.com ben
person enter ada@example.com ada | grep 'signed in: set_up'

step 'Somebody is removed after the backup'
backup=$(server backup | sed -n 's/^Backup: //p')
server person remove cy@example.com
is '401 office_session_ended' person open cy@example.com cy
server person add dee@example.com 'Dee Sender' sender

step 'Restore: everybody is signed out, and nobody signs in until somebody has looked'
server restore "$backup" --confirm "$address" | tee "$space/said"
grep -A 1 'These people were removed and can sign in again' "$space/said" | grep '  cy@example.com  Cy Sender, Example Ltd'
grep -A 1 'can no longer sign in:' "$space/said" | grep '  dee@example.com  Dee Sender, Example Ltd'
before=$(mails)
is '503 sign_in_closed' person ask ben@example.com
for name in ben cy; do is '503 sign_in_closed' person open "$name@example.com" "$name"; done
sleep 5
[ "$(mails)" = "$before" ] || wrong 'a code left the restored copy'
server status 2>&1 | grep 'Until then nobody can sign in here'
if server send-waiting --confirm no >"$space/said" 2>&1; then wrong 'it was accepted'; fi
grep 'Is this list right' "$space/said"
grep '  cy@example.com  Cy Sender, sender of Example Ltd' "$space/said"
server person remove cy@example.com
server send-waiting --confirm 'the old server is off' >"$space/said"
if grep 'cy@example.com' "$space/said"; then wrong 'somebody who was removed is in the list'; fi
# What the browsers kept from before is worth nothing, and the setup code neither.
for name in ben cy ada; do is '401 office_session_ended' person open "$name@example.com" "$name"; done
[ "$(docker exec osedocsign-db-1 psql -U postgres -d osedocsign -Atc "SELECT count(*) FROM esign.members WHERE data->'setup'<>'null'")" = 0 ] || wrong 'an old setup code still works'
person enter ben@example.com ben
is '201 Ben Sender' person open ben@example.com ben
server person new-device ada@example.com | grep 'Setup code: '

step 'Back to the database from before the restore'
old=$(server use-old | grep -o 'osedocsign_before_.*' | tail -n 1)
server use-old "$old" --confirm "$address" | tee "$space/said"
is '503 sign_in_closed' person open ben@example.com ben
server send-waiting --confirm 'the old server is off'
is '401 office_session_ended' person open ben@example.com ben
server person list | grep 'dee@example.com'

step 'Switched off, and on again'
person enter dee@example.com dee
is '201 Dee Sender' person open dee@example.com dee
server end-sign-ins
is '401 office_session_ended' person open dee@example.com dee
person enter dee@example.com dee
# Docker reads the line with a space in front too, so the script has to.
sed -i 's/^SIGN_IN=email$/ SIGN_IN=email/' "$folder/settings/service.env"
server apply
is '201 Dee Sender' person open dee@example.com dee
sed -i 's/^ SIGN_IN=email$/SIGN_IN=/' "$folder/settings/service.env"
server apply | grep 'Signing everybody out'
# Like an address that never existed.
is "$(person page /no-such-page)" person page
is '404 DENY' person page
server person list | grep 'SIGN_IN is not set'
sed -i 's/^SIGN_IN=$/SIGN_IN=email/' "$folder/settings/service.env"
server apply
# The browser still has its cookie.
is '401 office_session_ended' person open dee@example.com dee
person enter dee@example.com dee
is '201 Dee Sender' person open dee@example.com dee
server company 'Second Ltd' eve@example.com 'Eve Boss' | grep 'Setup code: '
refuses 'Say which company' server person remove eve@example.com
server person add fay@example.com 'Fay' sender --company 'Second Ltd'
no_foreign_tools
