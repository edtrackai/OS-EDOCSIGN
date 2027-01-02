#!/usr/bin/env bash
# An empty server becomes a running service, and no secret is seen anywhere on the way.
# shellcheck source-path=SCRIPTDIR source=lib.sh
. "$(dirname "$0")/lib.sh"
step 'Install'
folder=$space/server
start_watch
start_others
install_first TEST_EMAIL=operator@example.com
remember_secrets "$folder/settings"
sed -n 's/^PROXY_SECRET=//p' "$folder/proxy.env" >>"$secrets"
[ "$(mails)" = 1 ] || wrong 'the test email did not arrive'
[[ $(<"$folder/settings/service.env") == *"SMTP_PASSWORD=$mail_password"* ]] || wrong 'the mail password was changed'
server status | tee "$space/status"
grep -q 'Certificate until: 20' "$space/status"
[ "$(stat -c %a "$folder/settings/service.env" "$folder/settings/admin.env" "$folder/settings" "$folder" | tr '\n' ' ')" = '600 600 700 700 ' ]

step 'Use'
client sign first
server products | tee "$space/products"
[ "$(grep -c acc_ "$space/products")" = 1 ] || wrong 'a customer was listed as a product'

step 'Nothing else can be reached'
compose_id() { docker ps --quiet --filter "label=com.docker.compose.project=osedocsign" --filter "label=com.docker.compose.service=$1"; }
[ "$(docker ps --filter label=com.docker.compose.project=osedocsign --format '{{.Names}} {{.Ports}}' | grep -v caddy | grep -c -- '->' || true)" = 0 ] || wrong 'another port is open'
if docker exec "$(compose_id db)" timeout 5 bash -c 'exec 3<>/dev/tcp/1.1.1.1/443' 2>/dev/null; then wrong 'the database can reach the internet'; fi
[ -z "$(docker exec "$(compose_id app)" printenv ADMIN_DATABASE_URL POSTGRES_PASSWORD || true)" ] || wrong 'the service has the administrator of the database'

step 'Another user of this computer goes past Caddy and names an address of their own'
# People come in through Docker here, so the address of its network is the one that Caddy sees.
gateway=$(docker network inspect --format '{{(index .IPAM.Config 0).Gateway}}' osedocsign_outside)
client address first "$gateway"
inside=$(docker inspect --format '{{.NetworkSettings.Networks.osedocsign_outside.IPAddress}}' osedocsign-app-1)
client past-proxy direct "http://$inside:3000"
client address direct "$gateway"
cp "$folder/proxy.env" "$space/proxy-before"
server start
cmp "$folder/proxy.env" "$space/proxy-before" || wrong 'the secret changed without a reason'
rm "$folder/proxy.env"
server start
sed -n 's/^PROXY_SECRET=//p' "$folder/proxy.env" >>"$secrets"
client sign after-new-secret
client address after-new-secret "$gateway"

step 'Caddy and the service have different secrets, as after a start that was cut off'
before=$(docker inspect --format '{{.Id}}' "$(compose_id caddy)")
echo "PROXY_SECRET=$(printf '0%.0s' {1..64})" >"$folder/proxy.env"
cat >"$space/only-app.sh" <<SH
export OSEDOCSIGN_FOLDER=$folder OSEDOCSIGN_SETTINGS=$folder/settings OSEDOCSIGN_SOURCE=$folder/current OSEDOCSIGN_IMAGE=$(docker inspect --format '{{.Config.Image}}' "$(compose_id app)")
export OSEDOCSIGN_OUTGOING=send OSEDOCSIGN_SETTINGS_STATE=x OSEDOCSIGN_DATA_VERSION=x OSEDOCSIGN_HOST=signing.example.com OSEDOCSIGN_CADDY_CERTIFICATES=local_certs
docker compose --progress quiet --project-name osedocsign --project-directory $folder --env-file /dev/null -f $folder/current/server/compose.yaml -f $folder/current/server/compose.https.yaml \
  -f $folder/compose.override.yaml up --detach --no-deps --wait app
SH
bash "$space/only-app.sh"
[ "$(docker inspect --format '{{.Id}}' "$(compose_id caddy)")" = "$before" ] || wrong 'Caddy was made again too'
timeout 60 bash -c "until [ \"\$(curl --silent --output /dev/null --write-out '%{http_code}' --cacert '$folder/local-authority.crt' '$address/readyz')\" = 421 ]; do sleep 1; done"
server status 2>&1 | grep 'DOES NOT KNOW ITS CADDY'
grep -q proxy_secret_wrong <<<"$(docker logs "$(compose_id app)" 2>&1)" || wrong 'the service did not write a warning'
server start 2>&1 | tee "$space/said"
if grep 'DOES NOT KNOW ITS CADDY' "$space/said"; then wrong 'the start did not repair it'; fi
server status | grep '^Reached: '
client sign same-secret-again
client address same-secret-again "$gateway"

step 'A download that is cut off: Caddy writes the headers into its log, and not the secret'
client cut-download large
sleep 2
docker logs "$(compose_id caddy)" >"$space/caddy.log" 2>&1
grep -q 'aborting with incomplete response' "$space/caddy.log" || wrong 'Caddy wrote nothing about it, so this shows nothing'
if grep -F -f <(sed -n 's/^PROXY_SECRET=//p' "$folder/proxy.env") "$space/caddy.log"; then wrong 'the secret is in the log of Caddy'; fi

step 'Products and addresses'
refuses 'a product with this name already' server product 'my PRODUCT'
server new-key 'My product' --replace >/dev/null
product_key
client same first
refuses 'OFFICE_FRAME_ORIGINS must list exact' server allow http://app.example.com
server allow https://app.example.com
curl --silent --dump-header "$space/headers" --output /dev/null --cacert "$folder/local-authority.crt" "$address/office"
grep -q -i 'content-security-policy:.*frame-ancestors.*https://app.example.com' "$space/headers"
cp "$folder/settings/service.env" "$space/good"
sed -i 's/^SMTP_FROM=.*/SMTP_FROM=nobody/' "$folder/settings/service.env"
refuses 'SMTP_FROM must be' server apply
client same first
cp "$space/good" "$folder/settings/service.env"
echo ACCOUNT_EMAILS_PER_DAY=77 >>"$folder/settings/service.env"
server apply
[ "$(docker exec "$(compose_id app)" printenv ACCOUNT_EMAILS_PER_DAY)" = 77 ]

step 'Install again: nothing new is made'
cp "$folder/settings/service.env" "$space/settings-before"
first install --answers "$space/answers" --local >"$space/again"
cmp "$folder/settings/service.env" "$space/settings-before"
if grep -q esk_ "$space/again"; then wrong 'a second key was made'; fi
client same first

step 'The daily backup'
timeout 150 bash -c "until ls '$folder'/backups/daily-*.backup 2>/dev/null; do sleep 2; done"
server backup
server status | grep 'Last good backup'
# The hour of the day must not matter here: with no daily one at all it starts at once.
daily_again
timeout 60 bash -c "until ls '$folder'/backups/daily-*.backup 2>/dev/null; do sleep 1; done"
hour=$(date -u +%-H)
if ((hour >= 2)); then
  daily_again {10..25}
  timeout 60 bash -c "until [ ! -e '$folder/backups/daily-20260112t020000z.backup' ]; do sleep 1; done"
  [ "$(find "$folder/backups" -name 'daily-*' | wc -l)" = 14 ] || wrong 'not the newest 14 daily backups were kept'
  [ -e "$folder/backups/daily-20260125t020000z.backup" ] || wrong 'a newer one was removed'
  rm "$folder"/backups/daily-202601*
fi
printf 'a password for the export\n' >"$space/password"
cat "$space/password" >>"$secrets"
server export --password-file "$space/password"

step 'Operator commands'
server operator retry-failed | grep 'Made 0 failed jobs'
everything_sent
id=$(jq -r .id "$space/first.json")
account=$(docker exec "$(compose_id db)" psql -U postgres -d osedocsign -Atc "SELECT account_id FROM esign.requests WHERE id='$id'")
refuses 'Deletion cancelled' server operator delete-request "$account" "$id" 'The test is over' --confirm wrong
client same first
server operator delete-request "$account" "$id" 'The test is over' --confirm "$id"
client status first not_found

end_others 'dist/cli/index.js prepare-database' 'dist/cli/index.js new-settings' 'docker-ensure-initdb.sh' 'backup.sh make'

step 'Two commands at the same time, and a restart of Docker'
exec 7>"$folder/.lock"
flock 7
refuses 'Another command is working' server backup
exec 7>&-
sudo systemctl restart docker
timeout 90 bash -c "until curl --fail --silent --cacert '$folder/local-authority.crt' '$address/readyz'; do sleep 1; done"

step 'Secrets'
sleep 1
no_foreign_tools
end_watch 's/^Key: esk_.*//'
