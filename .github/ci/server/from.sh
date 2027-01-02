#!/usr/bin/env bash
# from VERSION: the database of a published version comes to this one, by an upgrade and by a restore, and goes back.
# Versions before 0.10.0 were published without the server script. They get it and its commands as 0.10.0 has them, and everything else is
# as it was published. From 0.10.0 on nothing is changed.
# shellcheck source-path=SCRIPTDIR source=lib.sh
. "$(dirname "$0")/lib.sh"
published=$1
case $published in 0.7.0) before=6 ;; 0.9.0 | 0.10.0) before=7 ;; 0.11.0 | 0.12.0) before=8 ;; 0.13.0) before=9 ;; 0.14.0 | 0.15.0) before=10 ;; 0.16.0) before=11 ;; *) wrong "no database version is known for $published" ;; esac
version=$(sed -n 's/^  "version": "\(.*\)",$/\1/p' "$repository/package.json")
published_source() { # VERSION FOLDER
  local from=https://github.com/edtrackai/OS-EDOCSIGN.git
  mkdir "$2"
  git -C "$repository" fetch --quiet --depth 1 "$from" "refs/tags/v$1"
  git -C "$repository" archive FETCH_HEAD | tar -C "$2" -x
  grep -q "^  \"version\": \"$1\"," "$2/package.json"
}
old=$space/source-$published
# While this source still has the number of the last published version, it gets another one here.
if [ "$version" = "$published" ]; then version=99.0.0; fi
new=$space/source-$version
published_source "$published" "$old"
mkdir "$new"
git -C "$repository" archive HEAD | tar -C "$new" -x
sed -i "s/^  \"version\": \".*\",/  \"version\": \"$version\",/" "$new/package.json"
own_script=yes
if [ ! -d "$old/server" ]; then
  own_script=''
  scripts=$space/source-0.10.0
  published_source 0.10.0 "$scripts"
  cp -R "$scripts/server" "$old/"
  cp -R "$scripts/src/cli" "$scripts/src/index.ts" "$old/src/"
  cp "$scripts/src/webhooks/index.ts" "$old/src/webhooks/"
fi
now=$(sed -n "s/^export const SCHEMA_VERSION = \([0-9]*\);/\1/p" "$new/src/store/index.ts")
grep -q "^export const SCHEMA_VERSION = $before;" "$old/src/store/index.ts"
database_is() { [ "$(docker exec osedocsign-db-1 psql -U postgres -d osedocsign -Atc 'SELECT version FROM esign.schema_version')" = "$1" ] || wrong "the database does not have version $1"; }

first_source=$old
install_first
server status | grep "Version $published"
database_is "$before"
client sign first
client send open
if [ "$published" = 0.7.0 ]; then client ask refused 2>/dev/null && wrong 'this is not 0.7.0: it lets signers fill something in'
else client ask asked-before; fi
sleep 3
docker stop test-mail >/dev/null
client send waiting
server export --plain "$space/export.backup"
docker start test-mail >/dev/null

how=(--from "$new")
if [ -n "$own_script" ]; then
  step 'The upgrade as people type it. The new version does not start, and the printed command goes back'
  how=()
  # As GitHub will give the new version. Everything else is downloaded as always.
  tar -C "$space" --transform "s#^source-$version#OS-EDOCSIGN-$version#" -czf "$space/new.tar.gz" "source-$version"
  cat >"$space/tools/curl" <<SH
#!/bin/bash
if [[ "\$*" != *' https://github.com/edtrackai/OS-EDOCSIGN/archive/refs/tags/v$version.tar.gz' ]]; then exec $(command -v curl) "\$@"; fi
while [ "\$1" != --output ]; do shift; done
cp "$space/new.tar.gz" "\$2"
SH
  cat >"$space/tools/docker" <<SH
#!/bin/bash
if [ -e "$space/once" ] && [[ "\$*" == *'up --detach'* ]]; then rm "$space/once"; echo 'It failed on purpose' >&2; exit 1; fi
exec $(command -v docker) "\$@"
SH
  chmod 755 "$space/tools/curl" "$space/tools/docker"
  : >"$space/once"
  refuses "To go back to version $published" server upgrade "$version"
  [ ! -e "$space/once" ] || wrong 'the start did not fail'
  database_is "$now"
  back=$(grep -a -o "$folder/versions/$published/server/osedocsign.sh restore .*" "$output" | tail -n 1)
  read -r script word file <<<"$back"
  server "$word" "$file" --confirm "$address"
  unset script
  server status | grep "Version $published"
  database_is "$before"
  client same first
  server send-waiting --confirm 'the old server is off'
fi

step 'A private key of the operator that only the number of the older versions can read'
openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out "$space/client.key"
sudo chown 1000:1000 "$space/client.key"
sudo chmod 600 "$space/client.key"
sed -i "s#:/mail-authority.crt:ro\"#&, \"$space/client.key:/client.key:ro\"#" "$folder/compose.override.yaml"
grep client.key "$folder/compose.override.yaml"
refuses "cannot read $space/client.key" server upgrade "$version" "${how[@]}"
[ ! -e "$folder/upgrading" ] || wrong 'the upgrade did begin'
client same first
server status | grep "Version $published"
sudo chown "$service_number" "$space/client.key"

step 'Upgrade'
server upgrade "$version" "${how[@]}"
server status | grep "Version $version"
database_is "$now"
client same first
client finish open
client finish waiting
if [ "$published" != 0.7.0 ]; then client answer asked-before; client finished asked-before; fi
client ask asked
client answer asked
client finished asked
client address asked "$(docker network inspect --format '{{(index .IPAM.Config 0).Gateway}}' osedocsign_outside)"
[ "$(docker inspect --format '{{.Config.User}}' osedocsign-app-1)" = "$service_number:$service_number" ] || wrong 'the service has a number that somebody can have'
docker exec osedocsign-app-1 cat /client.key | grep -c 'PRIVATE KEY' >/dev/null || wrong 'the service cannot read the key'
[ -s "$folder/proxy.env" ] || wrong 'an older server did not get the secret of its Caddy'
# What the old database has no place for: a backup must hold it from now on.
cp "$space/key" "$space/first-key"
product_key 'My product' look:manage
client look '#174a80'
client remind reminded
if [ "$before" != "$now" ]; then
  if docker run --rm --network osedocsign_inside --env-file "$folder/settings/service.env" "osedocsign:$published" >"$space/said" 2>&1; then wrong 'the old program started with the newer database'; fi
  grep -q command_failed "$space/said" || { cat "$space/said"; wrong 'it stopped for another reason'; }
fi

step 'Go back with the backup that the upgrade made'
backup=$(ls "$folder"/backups/before-upgrade-from-"$published"-* | tail -n 1)
newer=$(server backup | sed -n 's/^Backup: //p')
script=$folder/versions/$published/server/osedocsign.sh
if [ "$before" != "$now" ]; then refuses 'which is newer than this one' server restore "$newer" --confirm "$address"; fi
server restore "$backup" --confirm "$address"
unset script
server status | grep "Version $published"
database_is "$before"
# The key from after the upgrade is gone with the rest, as the restore said. The one from before works again.
grep -A 1 'These keys were made after the backup and will stop working' "$output" | grep 'My product'
cp "$space/first-key" "$space/key"
client same first
client status asked not_found
client status open in_progress
server send-waiting --confirm 'the old server is off'
client sign again

step "A backup of $published on an empty server with this version"
lose_server osedocsign
mv "$folder" "$space/lost"
override "$folder"
first_source=$new
script=$new/server/osedocsign.sh
server --folder "$space/none" check-backup "$space/export.backup" | grep 'The backup is good'
first restore "$space/export.backup" --local
unset script
database_is "$now"
server status | grep "Version $version"
client same first
server send-waiting --confirm 'the old server is off'
client finish open
client finish waiting
client ask asked-again
client answer asked-again
client finished asked-again
