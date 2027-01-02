#!/usr/bin/env bash
# A server with several addresses, of which the service gets only one: the line of the guide, word by word, and the address in it.
# shellcheck source-path=SCRIPTDIR source=lib.sh
. "$(dirname "$0")/lib.sh"
sudo ip address add 192.0.2.10/32 dev lo
echo "192.0.2.10 signing.example.com" | sudo tee -a /etc/hosts >/dev/null
start_mail
folder=$space/server
override "$folder" usual-ports
line=$(grep -o 'ports: !override \["192.0.2.10:80:80", "192.0.2.10:443:443"\]' "$repository/docs/operators.md") || wrong 'the guide has another line'
printf '  caddy:\n    %s\n' "$line" >>"$folder/compose.override.yaml"
# Something else has the other address, as on a server with several of them.
docker run -d --name test-web -p 127.0.0.1:443:443 -p 127.0.0.1:80:80 caddy:2 >/dev/null
answers_for "$space/answers" 'PRODUCT=My product'

step 'Install'
first install --answers "$space/answers" --local | tee "$space/said"
grep -q '^Key: esk_' "$space/said" || wrong 'the first key was not shown'
server status 2>&1 | tee "$space/status"
grep -q '^Reached: ' "$space/status"
product_key
client sign first

make_version() {
  next=$space/source-$1
  mkdir "$next"
  git -C "$repository" archive HEAD | tar -C "$next" -x
  sed -i "s/^  \"version\": \".*\",/  \"version\": \"$1\",/" "$next/package.json"
}
step 'Upgrade'
make_version 98.0.0
server upgrade 98.0.0 --from "$next" | tee "$space/said"
grep -q 'Version 98.0.0 runs' "$space/said"
client same first

step 'The new version works, and this computer cannot reach it: it is not stopped'
make_version 98.1.0
cat >"$space/tools/curl" <<'SH'
#!/bin/sh
echo 'No way to this address' >&2
exit 7
SH
chmod 755 "$space/tools/curl"
server upgrade 98.1.0 --from "$next" 2>&1 | tee "$space/said"
grep -q 'Nothing was stopped' "$space/said"
server status 2>&1 | grep 'NOT REACHED: No way to this address'
rm "$space/tools/curl"
[ ! -e "$folder/upgrading" ] || wrong 'the upgrade is not finished'
client same first
client sign second

step 'An address of version 6'
if sudo ip -6 address add 2001:db8::10/128 dev lo; then
  server stop
  sed -i 's/"192.0.2.10:80:80", "192.0.2.10:443:443"/"[2001:db8::10]:80:80", "[2001:db8::10]:443:443"/' "$folder/compose.override.yaml"
  server start
  server status 2>&1 | tee "$space/status"
  grep -q '^Reached: ' "$space/status"
fi
no_foreign_tools
