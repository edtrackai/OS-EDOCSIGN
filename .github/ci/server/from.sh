#!/usr/bin/env bash
# from VERSION: the database of a published version comes to this one, by an upgrade and by a restore, and goes back.
# These versions were published without the server script. Here they get that and its commands, and everything else is as it was published.
# shellcheck source-path=SCRIPTDIR source=lib.sh
. "$(dirname "$0")/lib.sh"
published=$1
case $published in 0.7.0) before=6 ;; *) before=7 ;; esac
version=$(sed -n 's/^  "version": "\(.*\)",$/\1/p' "$repository/package.json")
git -C "$repository" fetch --quiet --depth 1 https://github.com/edtrackai/OS-EDOCSIGN.git "refs/tags/v$published"
old=$space/source-$published
new=$space/source-$version
mkdir "$old" "$new"
git -C "$repository" archive FETCH_HEAD | tar -C "$old" -x
git -C "$repository" archive HEAD | tar -C "$new" -x
cp -R "$new/server" "$old/"
cp -R "$new/src/cli" "$new/src/index.ts" "$old/src/"
cp "$new/src/webhooks/index.ts" "$old/src/webhooks/"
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

step 'Upgrade'
server upgrade "$version" --from "$new"
server status | grep "Version $version"
database_is "$now"
client same first
client finish open
client finish waiting
if [ "$published" != 0.7.0 ]; then client answer asked-before; client finished asked-before; fi
client ask asked
client answer asked
client finished asked
if [ "$before" != "$now" ]; then
  if docker run --rm --network osedocsign_inside --env-file "$folder/settings/service.env" "osedocsign:$published" >"$space/said" 2>&1; then wrong 'the old program started with the newer database'; fi
  grep -q command_failed "$space/said" || { cat "$space/said"; wrong 'it stopped for another reason'; }
fi

step 'Go back with the backup that the upgrade made'
backup=$(ls "$folder"/backups/before-upgrade-from-"$published"-*)
newer=$(server backup | sed -n 's/^Backup: //p')
script=$folder/versions/$published/server/osedocsign.sh
if [ "$before" != "$now" ]; then refuses 'which is newer than this one' server restore "$newer" --confirm "$address"; fi
server restore "$backup" --confirm "$address"
unset script
server status | grep "Version $published"
database_is "$before"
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
