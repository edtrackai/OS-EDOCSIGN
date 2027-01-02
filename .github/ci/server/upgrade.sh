#!/usr/bin/env bash
# Upgrades that work, that fail before the database was changed, and that fail after it.
# shellcheck source-path=SCRIPTDIR source=lib.sh
. "$(dirname "$0")/lib.sh"
install_first
client sign first
version=$(sed -n 's/^  "version": "\(.*\)",$/\1/p' "$repository/package.json")
make_version() { # NUMBER: a copy of this source with another number, in $next
  next=$space/source-$1
  mkdir "$next"
  git -C "$repository" archive HEAD | tar -C "$next" -x
  sed -i "s/^  \"version\": \".*\",/  \"version\": \"$1\",/" "$next/package.json"
}
database_version() { sed -n 's/^export const SCHEMA_VERSION = \([0-9]*\);/\1/p' "$repository/src/store/index.ts"; }
newer_database() { sed -i "s/^export const SCHEMA_VERSION = .*/export const SCHEMA_VERSION = $(($(database_version) + $1));/" "$next/src/store/index.ts"; }

step 'An upgrade'
refuses "$version is installed, and 0.0.1 is older" server upgrade 0.0.1
make_version 98.0.0
refuses 'is not version 98.0.1' server upgrade 98.0.1 --from "$next"
newer_database 1
refuses 'Version 97.9.9 could not be downloaded. Nothing was changed' server upgrade 97.9.9
# As GitHub gives the version of a tag: everything inside one folder. Only this address is answered here.
tar -C "$space" --transform "s#^source-98.0.0#OS-EDOCSIGN-98.0.0#" -czf "$space/98.tar.gz" source-98.0.0
cat >"$space/tools/curl" <<SH
#!/bin/bash
if [[ "\$*" != *' https://github.com/edtrackai/OS-EDOCSIGN/archive/refs/tags/v98.0.0.tar.gz' ]]; then exec $(command -v curl) "\$@"; fi
while [ "\$1" != --output ]; do shift; done
cp "$space/98.tar.gz" "\$2"
SH
chmod 755 "$space/tools/curl"
server upgrade 98.0.0
server status | tee "$space/status"
grep -q 'Version 98.0.0' "$space/status"
client same first
client sign second
ls "$folder/backups/before-upgrade-from-$version-"*
docker image inspect "osedocsign:$version" >/dev/null
server upgrade 98.0.0 | grep 'installed already'
refuses "98.0.0 is installed, and $version is older" server upgrade "$version"

step 'The migration fails: the old version goes on by itself'
make_version 98.1.0
newer_database 2
sed -i "s/^    await admin.query('COMMIT');/    throw new Error('broken on purpose');/;" "$next/src/store/index.ts"
grep -q 'broken on purpose' "$next/src/store/index.ts"
refuses 'Version 98.0.0 runs as before. Nothing was changed' server upgrade 98.1.0 --from "$next"
client same second
client sign third

step 'The image cannot be built, or the settings do not fit: the service never stops'
make_version 98.2.0
echo 'RUN exit 3' >>"$next/Dockerfile"
started=$(docker inspect --format '{{.State.StartedAt}}' osedocsign-app-1)
refuses 'could not be built' server upgrade 98.2.0 --from "$next"
make_version 98.3.0
sed -i "s/^  const linkKey = key('LINK_KEY');/  required('A_NEW_SETTING');\n&/" "$next/src/config/index.ts"
refuses 'The new version needs other settings' server upgrade 98.3.0 --from "$next"
[ "$(docker inspect --format '{{.State.StartedAt}}' osedocsign-app-1)" = "$started" ] || wrong 'the service was stopped'

step 'The new version does not start after the migration: the printed command brings the backup back'
make_version 99.0.0
newer_database 3
sed -i "s/^    const worker = createWorker(/    throw new Error('broken on purpose');\n&/" "$next/src/index.ts"
grep -q 'broken on purpose' "$next/src/index.ts"
refuses 'To go back to version 98.0.0' server upgrade 99.0.0 --from "$next"
refuses 'Finish it first' server backup
back=$(grep -a -o "$folder/versions/98.0.0/server/osedocsign.sh restore .*" "$output" | tail -n 1)
read -r script word file <<<"$back"
server "$word" "$file" --confirm "$address"
unset script
server status | grep 'Version 98.0.0'
client same first
client same third
server send-waiting --confirm 'the old server is off'
client sign fourth
no_foreign_tools
