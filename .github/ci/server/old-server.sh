#!/usr/bin/bash
# Two installations on one computer, both behind another web server: the old one still runs while its copy is restored.
# Only the old one may write to people.
# shellcheck source-path=SCRIPTDIR source=lib.sh
. "$(dirname "$0")/lib.sh"
echo "127.0.0.1 signing.example.com" | sudo tee -a /etc/hosts >/dev/null
start_mail
override "$space/old" usual-ports
override "$space/new" usual-ports
folder=$space/old
answers_for "$space/answers" 'PRODUCT=My product'
first install --answers "$space/answers" --way behind --port 3001 --name old
product_key
address=http://127.0.0.1:3001
client sign first
docker stop test-mail >/dev/null
client send waiting
server export --plain "$space/export.backup"

step 'Restore it beside the old one'
refuses 'There is a database' bash "$repository/server/osedocsign.sh" restore "$space/export.backup" --folder "$space/third" --name old
refuses 'Another program uses port 3001' bash "$repository/server/osedocsign.sh" restore "$space/export.backup" --folder "$space/third" --name third --port 3001
folder=$space/new
first restore "$space/export.backup" --way behind --port 3002 --name new
docker start test-mail >/dev/null

step 'Each person gets one email, from the old server'
for _ in $(seq 1 120); do
  if [ "$(mails waiting@example.com)" -gt 0 ]; then break; fi
  sleep 1
done
sleep 20
count=$(mails waiting@example.com)
[ "$count" = 1 ] || wrong "waiting@example.com got $count emails"
address=http://127.0.0.1:3002
client same first
folder=$space/old
server status
address=http://127.0.0.1:3001
client same first
[ "$(docker ps --format '{{.Ports}}' --filter label=com.docker.compose.service=app | sort | tr '\n' ' ')" = '127.0.0.1:3001->3000/tcp 127.0.0.1:3002->3000/tcp ' ]
