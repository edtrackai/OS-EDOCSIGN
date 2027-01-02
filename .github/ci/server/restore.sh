#!/usr/bin/env bash
# The server is lost. Its backup comes back on an empty one: the same documents, and nobody is written to before it is allowed.
# shellcheck source-path=SCRIPTDIR source=lib.sh
. "$(dirname "$0")/lib.sh"
install_first
client sign first
step 'A document waits for its signature, and a second one was not even sent yet'
client send second
client finish second
client send open
client ask asked
sleep 3
docker stop test-mail >/dev/null
client send waiting
printf 'a password for the export\n' >"$space/password"
server export "$space/export.backup" --password-file "$space/password"
docker start test-mail >/dev/null
timeout 30 bash -c 'until curl --fail --silent --output /dev/null http://127.0.0.1:8025/api/v1/messages; do sleep 0.5; done'

step 'Check it, and break it'
script=$repository/server/osedocsign.sh
empty=$space/empty
mkdir "$empty"
check() { (cd "$empty" && folder=$empty/none && server --folder "$folder" check-backup "$@"); }
check "$space/export.backup" --password-file "$space/password" | tee "$space/checked"
grep -q 'Checked 5 documents, 2 finished requests' "$space/checked"
[ -z "$(docker ps --all --quiet --filter label=osedocsign.check)$(docker network ls --quiet --filter label=osedocsign.check)" ] || wrong 'the check left something behind'
echo 'another password' >"$space/wrong-password"
refuses 'password is wrong' check "$space/export.backup" --password-file "$space/wrong-password"
size=$(stat -c %s "$space/export.backup")
head -c $((size - 1000)) "$space/export.backup" >"$space/short"
refuses 'damaged or incomplete' check "$space/short" --password-file "$space/password"
cp "$space/export.backup" "$space/changed"
printf 'x' | dd of="$space/changed" bs=1 seek=$((size / 2)) conv=notrunc status=none
refuses 'damaged or incomplete' check "$space/changed" --password-file "$space/password"
server --folder "$folder" export "$space/plain.backup" --plain
cp "$space/plain.backup" "$space/changed"
printf 'xxxx' | dd of="$space/changed" bs=1 seek=$(($(stat -c %s "$space/changed") / 2)) conv=notrunc status=none
refuses 'contents are not what was written' check "$space/changed"
echo 'no backup' >"$space/other"
refuses 'not a backup of this service' check "$space/other"
# A whole file with a document that was changed inside the database.
mkdir "$space/inside"
tar -C "$space/inside" -xf "$space/plain.backup"
docker run -d --rm --name test-db -e POSTGRES_PASSWORD=x postgres:16-trixie >/dev/null
timeout 60 bash -c 'until docker exec test-db pg_isready -q -h 127.0.0.1; do sleep 1; done'
docker exec test-db psql -q -U postgres -c 'CREATE ROLE osedocsign' -c 'CREATE ROLE osedocsign_migrator' -c 'CREATE DATABASE changed'
docker exec -i test-db pg_restore -U postgres -d changed <"$space/inside/database.dump"
docker exec test-db psql -q -U postgres -d changed -c "UPDATE esign.blobs SET bytes=set_byte(bytes,200,get_byte(bytes,200)#1) WHERE id LIKE '%.sealed'"
docker exec test-db pg_dump -U postgres -Fc changed >"$space/inside/database.dump"
(cd "$space/inside" && sha256sum manifest.json service.env server.env database.dump >SHA256SUMS && tar -cf "$space/changed" manifest.json service.env server.env database.dump SHA256SUMS)
refuses 'THIS BACKUP IS NOT GOOD' check "$space/changed"
docker stop test-db >/dev/null

step 'Lose the server and restore on an empty one'
lose_server osedocsign
mv "$folder" "$space/lost"
override "$folder"
before=$(mails)
refuses 'password is wrong' first restore "$space/export.backup" --local --password-file "$space/wrong-password"
[ -z "$(docker volume ls --quiet --filter label=com.docker.compose.project=osedocsign)" ] || wrong 'a refused backup left a database'
first restore "$space/export.backup" --local --password-file "$space/password"
unset script
client same first
client same second

step 'Nobody is written to'
docker ps --filter label=com.docker.compose.service=app --format '{{.Command}}' --no-trunc | grep -- '--outgoing-work=hold'
client send later
sleep 15
[ "$(mails)" = "$before" ] || wrong 'an email left the restored copy'
server allow https://app.example.com
server stop
server start
sleep 5
[ "$(mails)" = "$before" ] || wrong 'an email left after another command'
server status | grep 'emails\{0,1\}, .* are waiting'
client answer asked
grep -q ' and 1 document to finish are waiting' <<<"$(server status 2>&1)" || wrong 'a document with answers that waits to be finished is not counted'
client status asked completing
server send-waiting --confirm yes >"$space/refused" 2>&1 && wrong 'it was let go without the right words'
grep -q 'waiting@example.com' "$space/refused"
[ "$(mails)" = "$before" ]

step 'Let it go: the waiting people get their email, and links from before the loss still work'
server send-waiting --confirm 'the old server is off'
client finish waiting
client finish later
client finish open
client finished asked
client same first
server export --plain "$space/second.backup"
server check-backup "$space/second.backup"
