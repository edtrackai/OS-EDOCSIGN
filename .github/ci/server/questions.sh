#!/usr/bin/env bash
# A person installs by answering the questions, makes a mistake on the way, and makes and restores a backup with a password.
# shellcheck source-path=SCRIPTDIR source=lib.sh
. "$(dirname "$0")/lib.sh"
echo "127.0.0.1 signing.example.com" | sudo tee -a /etc/hosts >/dev/null
start_mail
folder=$space/server
override "$folder"
typing() { # COMMAND... and on the input: QUESTION|ANSWER
  tr '|' '\t' >"$space/typed"
  python3 -I "$here/type.py" "$space/typed" env "PATH=$space/tools:$PATH" bash "$@" | tee -a "$output" | tee "$space/said"
}
step 'Install'
typing "$repository/server/osedocsign.sh" install --folder "$folder" --local <<TEXT
Web address of the service|http://signing.example.com
Which way|
Name of the mail server|mail.example.com
Its port|2525
User name|signing@example.com
Password for it|a wrong one
Address that the emails|
Do people sign in here|yes
Name of your company|Example Ltd
Name of the first person|Ada Boss
Email address of this person|ada@example.com
that will show the signing screens|https://app.example.com
Name of that software|My product
Web address of the service|$address
Which way|
Name of the mail server|
Its port|
User name|
Password for it|
Address that the emails|
Do people sign in here|
Name of your company|
Name of the first person|
Email address of this person|
that will show the signing screens|
Name of that software|
Enter the mail settings again|a
Name of the mail server|
Its port|
User name|
Password for it|$mail_password
Address that the emails|
Send a test email|operator@example.com
TEXT
grep -q 'ADDRESS must start with https' "$space/said"
if grep -F "$mail_password" "$space/said"; then wrong 'the password was shown'; fi
[ "$(mails operator@example.com)" = 1 ] || wrong 'the test email did not arrive'
[[ $(<"$folder/settings/service.env") == *"SMTP_PASSWORD=$mail_password"* ]] || wrong 'the mail password was changed'
grep -q 'Setup code: ' "$space/said" || wrong 'the first manager got no setup code'
server person list | grep 'ada@example.com'
product_key
client sign first

step 'Export with a password, and go back to it'
typing "$folder/osedocsign" export "$space/export.backup" <<'TEXT'
Password of the backup|a password for the export
The same again|a password for the export
TEXT

step 'A password is the same, typed or in a file'
spaces='  a password with spaces at its ends  '
typing "$folder/osedocsign" export "$space/typed.backup" <<TEXT
Password of the backup|$spaces
The same again|$spaces
TEXT
printf '%s\r\nanother line\n' "$spaces" >"$space/password"
server check-backup "$space/typed.backup" --password-file "$space/password" | grep 'The backup is good'
server export "$space/file.backup" --password-file "$space/password"
typing "$folder/osedocsign" check-backup "$space/file.backup" <<TEXT
Password of the backup|$spaces
TEXT
grep -q 'The backup is good' "$space/said"
for bad in 'a\tpassword with a tab' 'a password with two ends\r\r\n' 'a zero \0 in the password' '\xef\xbb\xbfa password from Windows'; do
  printf "$bad" >"$space/password"
  refuses 'is not a plain password' server export "$space/never.backup" --password-file "$space/password"
done
refuses 'does not exist' server export "$space/never.backup" --password-file "$space/no-file"
[ ! -e "$space/never.backup" ]
client sign second
typing "$folder/osedocsign" restore "$space/export.backup" <<TEXT
Password of the backup|a password for the export
to go on|$address
TEXT
client same first
client status second not_found
typing "$folder/osedocsign" send-waiting <<'TEXT'
to go on|the old server is off
TEXT
everything_sent
id=$(jq -r .id "$space/first.json")
account=$(docker exec osedocsign-db-1 psql -U postgres -d osedocsign -Atc "SELECT account_id FROM esign.requests WHERE id='$id'")
typing "$folder/osedocsign" operator delete-request "$account" "$id" 'The test is over' <<TEXT
Type the record ID|$id
TEXT
client status first not_found
no_foreign_tools
