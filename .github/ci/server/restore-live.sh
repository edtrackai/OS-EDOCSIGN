#!/usr/bin/env bash
# Go back to a backup on the server that is in use, see what that changes, and go back again.
# shellcheck source-path=SCRIPTDIR source=lib.sh
. "$(dirname "$0")/lib.sh"
folder=$space/server
start_others
install_first
server backup
# From before there was any customer. The name keeps it apart from the later ones.
mv "$folder"/backups/manual-*.backup "$space/before.backup"
client sign first
cp "$space/key" "$space/good-key"
server backup
backup=$(ls "$folder"/backups/manual-*.backup)

step 'Life goes on after the backup'
client sign after
leaked=$(server products | grep -o 'key_[a-z0-9]*' | head -n 1)
server revoke "$leaked"
everything_sent
id=$(jq -r .id "$space/first.json")
account=$(docker exec osedocsign-db-1 psql -U postgres -d osedocsign -Atc "SELECT account_id FROM esign.requests WHERE id='$id'")
server operator delete-request "$account" "$id" 'Asked to be forgotten' --confirm "$id"

step 'Without the right answer nothing changes'
refuses 'Nothing was changed' server restore "$backup" --confirm yes
client same after
client status first not_found
server status
[ -z "$(docker exec osedocsign-db-1 psql -U postgres -Atc "SELECT datname FROM pg_database WHERE datname LIKE 'osedocsign_%'")" ] || wrong 'a database was left behind'
if [ -e "$folder/settings.next" ]; then wrong 'settings were left behind'; fi

step 'Go back'
server restore "$backup" --confirm "$address" | tee "$space/said"
grep -q '1 request made after the backup will be missing, 1 of them' "$space/said"
grep -A1 'were revoked and will work again' "$space/said" | grep "$leaked"
grep -A1 'were erased and will be back' "$space/said" | grep "request $id"
client same first
client status after not_found
old=$(server delete-old | grep -o 'osedocsign_before_.*')
[ -d "$folder/settings-${old#osedocsign_}" ] || wrong 'the old settings were not kept'

step 'And back again'
server use-old "$old" --confirm "$address"
client same after
client status first not_found
other=$(server delete-old | grep -o 'osedocsign_before_.*')
[ "$other" != "$old" ]
refuses 'Nothing was changed' server delete-old "$other" --confirm no
server delete-old "$other" --confirm "$other"
[ -z "$(server delete-old | grep -o 'osedocsign_before_.*')" ]
server send-waiting --confirm 'the old server is off'
client sign last

end_others 'dist/cli/index.js check-database' 'dist/cli/index.js describe-database' 'pg_restore'

step 'A backup of another address is refused here'
folder=$space/other
override "$folder" usual-ports
sed "s#^ADDRESS=.*#ADDRESS=https://other.example.com#" "$space/answers" >"$space/other-answers"
first install --answers "$space/other-answers" --way behind --port 3009 --name other
server export --plain "$space/other.backup"
folder=$space/server
refuses 'This backup belongs to https://other.example.com' server restore "$space/other.backup" --confirm "$address"
client same last

step 'A customer leaves after a backup, and the backup brings them back shut'
server backup
# shellcheck disable=SC2012 # The script chose these names.
backup=$(ls -t "$folder"/backups/manual-*.backup | head -n 1)
customer=$(docker exec osedocsign-db-1 psql -U postgres -d osedocsign -Atc "SELECT data->>'customerId' FROM esign.customers")
[ "$account" = "$customer" ] || wrong 'the account is not the one of the customer'
name=$(docker exec osedocsign-db-1 psql -U postgres -d osedocsign -Atc "SELECT data->>'name' FROM esign.accounts WHERE id='$account'")
refuses 'Close the account first' server operator erase-account "$account" 0 --confirm "$name"
server operator close-account "$account" cancel
refuses 'not the name' server operator erase-account "$account" 0 --end-file-links --confirm wrong
server operator erase-account "$account" 0 --end-file-links --confirm "$name" | tee "$space/said"
grep -q 'Documents that were sent: ' "$space/said"
grep -q 'The account was erased' "$space/said"
server restore "$backup" --confirm "$address" | tee "$space/said"
grep -A1 'were erased and will be back, shut' "$space/said" | grep "$account"
server send-waiting --confirm 'the old server is off' | grep "ERASED BEFORE: $name"
server operator erase-account "$account" 0 --end-file-links --confirm "$name"
server operator closed-accounts | grep "^$account  erased"

step 'That is still known after a backup from before there was this customer'
server restore "$space/before.backup" --confirm "$address"
[ "$(docker exec osedocsign-db-1 psql -U postgres -d osedocsign -Atc 'SELECT count(*) FROM esign.customers')" = 0 ] || wrong 'the backup already had the customer'
server operator closed-accounts | grep "^$account  erased"
server restore "$backup" --confirm "$address" | tee "$space/said"
grep -A1 'were erased and will be back, shut' "$space/said" | grep "$account"
server send-waiting --confirm 'the old server is off' | grep "ERASED BEFORE: $name"

step 'The short way to erase again works only while nothing is sent'
refuses 'There is no account' server operator erase-account "acc_$(printf 'a%.0s' {1..26})" --again --confirm "$name"
server restore "$backup" --confirm "$address"
server operator reopen-account "$account"
server operator erase-account "$account" --again --confirm "$name" | grep 'The account was erased'
server restore "$backup" --confirm "$address"
server operator reopen-account "$account"
server send-waiting --confirm 'the old server is off'
refuses "close-account $account cancel" server operator erase-account "$account" --again --confirm "$name"
client same last
server status
