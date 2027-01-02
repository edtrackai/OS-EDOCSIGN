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
that will show the signing screens|https://app.example.com
Name of that software|My product
Web address of the service|$address
Which way|
Name of the mail server|
Its port|
User name|
Password for it|
Address that the emails|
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
product_key
client sign first

step 'Export with a password, and go back to it'
typing "$folder/osedocsign" export "$space/export.backup" <<'TEXT'
Password of the backup|a password for the export
The same again|a password for the export
TEXT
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
