#!/usr/bin/env bash
# The script of this version restores on a server that still runs the published 0.10.0, and both versions meet the database of the other.
# shellcheck source-path=SCRIPTDIR source=lib.sh
. "$(dirname "$0")/lib.sh"
version=$(sed -n 's/^  "version": "\(.*\)",$/\1/p' "$repository/package.json")
old=$space/source-0.10.0
new=$space/source-$version
mkdir "$old" "$new"
git -C "$repository" fetch --quiet --depth 1 https://github.com/edtrackai/OS-EDOCSIGN.git refs/tags/v0.10.0
git -C "$repository" archive FETCH_HEAD | tar -C "$old" -x
git -C "$repository" archive HEAD | tar -C "$new" -x
aside() { server use-old | grep -o 'osedocsign_before_.*' | tail -n 1; }
first_source=$old
install_first
cp "$space/key" "$space/first-key"
client sign first
backup=$(server backup | sed -n 's/^Backup: //p')

step 'Restore with the newer script, which was only downloaded'
script=$new/server/osedocsign.sh
server --folder "$folder" restore "$backup" --confirm "$address"
unset script
server status | grep "Version $version"
client same first
server send-waiting --confirm 'the old server is off'
product_key 'My product' look:manage
client look '#174a80'
client remind slow

step 'The old version with the newer database'
script=$folder/versions/0.10.0/server/osedocsign.sh
server restore "$backup" --confirm "$address" >/dev/null
newer=$(aside)
refuses 'made by a newer version' server use-old "$newer" --confirm "$address"
unset script
server status | grep 'Version 0.10.0'
cp "$space/key" "$space/second-key"
cp "$space/first-key" "$space/key"
client same first
client status slow not_found
server send-waiting --confirm 'the old server is off'

step 'Upgrade, and take the newer database back'
server upgrade "$version" --from "$new"
server use-old "$newer" --confirm "$address" >/dev/null
cp "$space/second-key" "$space/key"
client same first
client look-is '#174a80'
server send-waiting --confirm 'the old server is off'
client finish slow
everything_sent
[ "$(mails slow@example.com)" = 2 ] || wrong "$(mails slow@example.com) emails came instead of 2"
