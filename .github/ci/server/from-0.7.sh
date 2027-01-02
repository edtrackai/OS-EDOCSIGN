#!/usr/bin/env bash
# The database of 0.7.0 comes to this version, by an upgrade and by a restore, and goes back to 0.7.0.
# 0.7.0 was published without the server script. Here it gets that and its commands, and everything else is as it was published.
# shellcheck source-path=SCRIPTDIR source=lib.sh
. "$(dirname "$0")/lib.sh"
version=$(sed -n 's/^  "version": "\(.*\)",$/\1/p' "$repository/package.json")
git -C "$repository" fetch --quiet --depth 1 https://github.com/edtrackai/OS-EDOCSIGN.git refs/tags/v0.7.0
old=$space/source-0.7.0
new=$space/source-$version
mkdir "$old" "$new"
git -C "$repository" archive FETCH_HEAD | tar -C "$old" -x
git -C "$repository" archive HEAD | tar -C "$new" -x
cp -R "$new/server" "$old/"
cp -R "$new/src/cli" "$new/src/index.ts" "$old/src/"
cp "$new/src/webhooks/index.ts" "$old/src/webhooks/"
grep -q '^export const SCHEMA_VERSION = 6;' "$old/src/store/index.ts"
database_is() { [ "$(docker exec osedocsign-db-1 psql -U postgres -d osedocsign -Atc 'SELECT version FROM esign.schema_version')" = "$1" ] || wrong "the database does not have version $1"; }

first_source=$old
install_first
server status | grep 'Version 0.7.0'
database_is 6
client sign first
client send open
client ask refused 2>/dev/null && wrong 'this is not 0.7.0: it lets signers fill something in'
sleep 3
docker stop test-mail >/dev/null
client send waiting
server export --plain "$space/export.backup"
docker start test-mail >/dev/null

step 'Upgrade'
server upgrade "$version" --from "$new"
server status | grep "Version $version"
database_is 7
client same first
client finish open
client finish waiting
client ask asked
client answer asked
client finished asked
if docker run --rm --network osedocsign_inside --env-file "$folder/settings/service.env" osedocsign:0.7.0 >"$space/said" 2>&1; then wrong '0.7.0 started with the newer database'; fi
grep -q command_failed "$space/said" || { cat "$space/said"; wrong 'it stopped for another reason'; }

step 'Go back with the backup that the upgrade made'
backup=$(ls "$folder"/backups/before-upgrade-from-0.7.0-*)
newer=$(server backup | sed -n 's/^Backup: //p')
script=$folder/versions/0.7.0/server/osedocsign.sh
refuses 'which is newer than this one' server restore "$newer" --confirm "$address"
server restore "$backup" --confirm "$address"
unset script
server status | grep 'Version 0.7.0'
database_is 6
client same first
client status asked not_found
client status open in_progress
server send-waiting --confirm 'the old server is off'
client sign again

step 'A backup of 0.7.0 on an empty server with this version'
lose_server osedocsign
mv "$folder" "$space/lost"
override "$folder"
first_source=$new
script=$new/server/osedocsign.sh
server --folder "$space/none" check-backup "$space/export.backup" | grep 'The backup is good'
first restore "$space/export.backup" --local
unset script
database_is 7
server status | grep "Version $version"
client same first
server send-waiting --confirm 'the old server is off'
client finish open
client finish waiting
client ask asked-again
client answer asked-again
client finished asked-again
