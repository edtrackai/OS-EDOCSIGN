#!/usr/bin/env bash
# A server with a signing certificate: the settings as the guide writes them, a backup, the loss of the server, an upgrade, and an outside signer.
# shellcheck source-path=SCRIPTDIR source=lib.sh
. "$(dirname "$0")/lib.sh"
start_watch
install_first
remember_secrets "$folder/settings"
client sign before
client certificate before none

step 'The commands of the guide, with the settings file of the server'
cp -R "$repository/examples" "$space/examples"
guide=$(sed -n '/^### With a key in a file/,/^### With an outside/p' "$repository/docs/operators.md" | sed -n '/^```sh/,/^```/p' | grep -v '^```')
[ "$(wc -l <<<"$guide")" = 4 ] || wrong 'the guide has other commands now'
(cd "$space" && bash -euc "${guide//.env/$folder/settings/service.env}" 2>/dev/null)
sed -n 's/^PDF_SIGNING_KEY=//p' "$folder/settings/service.env" >>"$secrets"
server apply
client sign sealed
client certificate sealed

step 'A key that belongs to another certificate'
cp "$folder/settings/service.env" "$space/good"
openssl genrsa 2048 2>/dev/null | openssl base64 -A >"$space/other.key"
sed -i "s#^PDF_SIGNING_KEY=.*#PDF_SIGNING_KEY=$(<"$space/other.key")#" "$folder/settings/service.env"
refuses 'PDF_SIGNING_KEY does not belong to PDF_SIGNING_CERTIFICATE' server apply
cp "$space/good" "$folder/settings/service.env"

step 'Upgrade'
next=$space/source-98
mkdir "$next"
git -C "$repository" archive HEAD | tar -C "$next" -x
sed -i 's/^  "version": ".*",/  "version": "98.0.0",/' "$next/package.json"
server upgrade 98.0.0 --from "$next"
client same sealed
client sign upgraded
client certificate upgraded

step 'Lose the server and restore'
server export --plain "$space/export.backup"
lose_server osedocsign
mv "$folder" "$space/lost"
override "$folder"
script=$space/lost/versions/98.0.0/server/osedocsign.sh server --folder "$folder" restore "$space/export.backup" --local
cmp <(grep ^PDF_ "$space/good") <(grep ^PDF_ "$folder/settings/service.env") || wrong 'the certificate is another one'
remember_secrets "$folder/settings"
client same before
client same upgraded
server send-waiting --confirm 'the old server is off'
client sign restored
client certificate restored

step 'An outside signer in a container of its own, as the guide describes it'
# The same lines as in the guide, in the folder of this installation.
sed -n '/^services:$/,/^```$/p' "$repository/docs/operators.md" | sed -n '/^  signer:/,/^```$/p' | grep -v '^```' | sed "s#/opt/osedocsign#$folder#" >"$space/signer.yaml"
grep -q network_mode "$space/signer.yaml"
cat "$space/signer.yaml" >>"$folder/compose.override.yaml"
(umask 022 && cp "$here/adapter.mjs" "$folder/adapter.mjs")
token=$(openssl rand -hex 32)
echo "$token" >>"$secrets"
printf 'PDF_SIGNING_TOKEN=%s\nSEAL_KEY=%s\n' "$token" "$(sed -n 's/^PDF_SIGNING_KEY=//p' "$space/good")" >"$folder/signer.env"
sed -i '/^PDF_SIGNING_KEY=/d' "$folder/settings/service.env"
printf 'PDF_SIGNING_URL=http://127.0.0.1:8790/\nPDF_SIGNING_TOKEN=%s\n' "$token" >>"$folder/settings/service.env"
server apply
client sign outside
client certificate outside
# A new container of the service needs a new one of the adapter, because they share their network.
server allow https://app.example.com
client sign again
client certificate again
server operator reissue-links
client sign links
client certificate links
server stop
server start
client sign last
client certificate last
docker logs osedocsign-signer-1 | grep -c 'signed a hash'

step 'Secrets'
end_watch 's/^Key: esk_.*//'
