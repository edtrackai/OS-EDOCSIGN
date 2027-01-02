#!/usr/bin/env bash
# One template to many people through a backup and a restore: what was running stays still until its sender says so.
# shellcheck source-path=SCRIPTDIR source=lib.sh
. "$(dirname "$0")/lib.sh"
install_first
product_key 'My product' templates:write
client many crowd 300
backup=$(server backup | sed -n 's/^Backup: //p')
client many-is crowd running

step 'Go back to the backup while it was being sent'
server restore "$backup" --confirm "$address" >/dev/null
client many-is crowd stopped | tee "$space/stopped"
before=$(mails)
refuses 'stopped: Lease to many people, by Sender: ' server send-waiting --confirm no
sleep 20
[ "$(mails)" = "$before" ] || wrong 'an email left the restored service'

step 'Letting the waiting emails go does not let the table go on'
server send-waiting --confirm 'the old server is off'
everything_sent
sleep 30
client many-is crowd stopped | diff "$space/stopped" - || wrong 'the table went on by itself'

step 'It goes on when its sender says so, and nobody is left out or asked twice'
client many-on crowd
