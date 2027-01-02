#!/usr/bin/env bash
# What goes wrong on real servers: wrong answers, a taken port, lost settings, a full disk.
# shellcheck source-path=SCRIPTDIR source=lib.sh
. "$(dirname "$0")/lib.sh"
echo "127.0.0.1 signing.example.com" | sudo tee -a /etc/hosts >/dev/null
start_mail
# A small disk of its own for the folder.
folder=$space/disk/server
mkdir "$space/disk"
sudo mount -t tmpfs -o "size=3300m,uid=$(id -u),gid=$(id -g)" tmpfs "$space/disk"
override "$folder"
nothing_started() { [ -z "$(docker volume ls --quiet --filter label=com.docker.compose.project=osedocsign)" ] || wrong 'a database was made'; }

step 'Wrong answers'
refuses 'Use --answers FILE' first install
answers_for "$space/answers" 'PRODUCT=My product'
sed 's/^ADDRESS=.*/ADDRESS=http:\/\/signing.example.com/' "$space/answers" >"$space/wrong"
refuses 'ADDRESS must start with https' first install --answers "$space/wrong" --local
sed 's/^SMTP_PASSWORD=.*/SMTP_PASSWORD=wrong/' "$space/answers" >"$space/wrong"
refuses 'refused the user name or the password' first install --answers "$space/wrong" --local
sed 's/^SMTP_PORT=.*/SMTP_PORT=2526/' "$space/answers" >"$space/wrong"
refuses 'mail server cannot be reached' first install --answers "$space/wrong" --local
nothing_started

step 'A taken port'
override "$folder" usual-ports
docker run -d --name test-web -p 127.0.0.1:443:443 caddy:2 >/dev/null
refuses 'Another program uses port 443' first install --answers "$space/answers" --local
docker rm --force test-web >/dev/null
nothing_started
# On another address of this computer, where a look at 127.0.0.1 would not find it.
docker run -d --name test-web -p 127.0.0.3:80:80 caddy:2 >/dev/null
refuses 'Another program uses port 80' first install --answers "$space/answers" --local
docker rm --force test-web >/dev/null
nothing_started
echo precious >"$space/disk/file"
refuses 'has other files in it' bash "$repository/server/osedocsign.sh" install --folder "$space/disk" --answers "$space/answers"

override "$folder"
first install --answers "$space/answers" --local
product_key
client sign first

step 'A port is taken while the service is off'
server stop
docker run -d --name test-web -p 127.0.0.1:443:443 caddy:2 >/dev/null
refuses 'The service did not start' server start
docker rm --force test-web >/dev/null
server start
client same first

step 'The disk is full'
server backup
timeout 120 bash -c "until ls '$folder'/backups/daily-*.backup 2>/dev/null; do sleep 2; done"
ls "$folder/backups" >"$space/backups"
free=$(df -PB1 "$space/disk" | awk 'NR==2 {print $4}')
fallocate -l $((free - 60 * 1048576)) "$space/disk/filler"
refuses 'Not enough space for a backup' server backup
ls "$folder/backups" | diff "$space/backups" - || wrong 'a backup was removed'
daily_again
timeout 60 bash -c "until [ -s '$folder/backups/last-problem.txt' ]; do sleep 1; done"
server status 2>&1 | tee "$space/status"
grep -A3 'THE LAST DAILY BACKUP DID NOT WORK' "$space/status" | grep 'Not enough space'
client same first
rm "$space/disk/filler"
server backup
daily_again
timeout 60 bash -c "until ls '$folder'/backups/daily-*.backup 2>/dev/null && [ ! -e '$folder/backups/last-problem.txt' ]; do sleep 1; done"

step 'Settings are lost, the database is there: no new keys'
mv "$folder/settings" "$space/settings"
refuses 'There is a database of an installation' first install --answers "$space/answers" --local
refuses 'There is a database of an installation' first restore "$(ls "$folder"/backups/manual-*.backup | head -n 1)" --local
mv "$space/settings" "$folder/settings"
server start
client same first
no_foreign_tools
