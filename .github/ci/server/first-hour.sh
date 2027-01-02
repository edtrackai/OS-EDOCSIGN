#!/usr/bin/env bash
# The first hour of a new operator. Every command comes out of the guide itself and is typed on an empty Ubuntu that has only Docker, curl and sudo.
# The guide is changed only where it must be: names of files, a certificate for tests, and a download that is not published yet.
# shellcheck source-path=SCRIPTDIR source=lib.sh
. "$(dirname "$0")/lib.sh"
version=$(sed -n 's/^  "version": "\(.*\)",$/\1/p' "$repository/package.json")
next=99.0.0
machine() { # NAME: an empty server
  docker run -d --privileged --name "$1" --hostname "$1" --add-host signing.example.com:127.0.0.1 -v /var/lib/docker -v "$space/mail:$space/mail:ro" ubuntu:24.04 sleep infinity >/dev/null
  docker exec "$1" bash -ec "
    export DEBIAN_FRONTEND=noninteractive
    for try in 1 2 3; do apt-get -q update && apt-get -q install -y --no-install-recommends curl ca-certificates sudo && break; sleep 10; done
    curl --fail --silent --show-error --location --retry 5 https://get.docker.com | sh
    useradd --create-home --shell /bin/bash person
    echo 'person ALL=(ALL) NOPASSWD: ALL' >/etc/sudoers.d/person" >"$space/$1.log" 2>&1 || { tail -n 20 "$space/$1.log"; wrong 'the empty server could not be made'; }
  docker exec -d "$1" sh -c 'exec dockerd >/var/log/dockerd.log 2>&1'
  docker exec "$1" timeout 60 sh -c 'until docker info >/dev/null 2>&1; do sleep 1; done'
  docker save postgres:16-trixie caddy:2 node:22-bookworm-slim | docker exec -i "$1" docker load >/dev/null
  # The test mail server has an authority of its own. Nobody else needs this file.
  override "$space/for-machine" usual-ports
  docker exec "$1" mkdir /opt/osedocsign
  sed 's/host-gateway/172.17.0.1/' "$space/for-machine/compose.override.yaml" | docker exec -i "$1" sh -c 'cat >/opt/osedocsign/compose.override.yaml'
  # The versions that the guide downloads, as GitHub will give them.
  docker cp -q "$space/downloads" "$1:/downloads"
  docker exec -i "$1" sh -c 'cat >/usr/local/bin/curl; chmod 755 /usr/local/bin/curl' <<'SH'
#!/bin/bash
for word; do case $word in https://github.com/edtrackai/OS-EDOCSIGN/archive/refs/tags/v*) tag=${word##*/v} ;; esac; done
if [ -z "${tag:-}" ]; then exec /usr/bin/curl "$@"; fi
while [ "$1" != --output ]; do shift; done
cp "/downloads/$tag" "$2"
SH
}
# A block of commands in the guide: the first one after the heading that has the text.
block() { # FILE HEADING TEXT
  awk -v heading="$2" -v text="$3" '
    /^```/ { if (code) { if (wanted && index(all, text)) { printf "%s", all; found = 1; exit } code = 0 } else { code = 1; all = "" } next }
    /^#/ && !code { wanted = ($0 ~ "^#+ " heading "$") }
    code { all = all $0 "\n" }
    END { if (!found) exit 1 }' "$repository/$1" || wrong "the guide has no block with $3 under $2"
}
on=first-hour
run() { # A command as the person types it. On the input: QUESTION|ANSWER
  echo; echo "person@$on:~\$ $1"
  tr '|' '\t' >"$space/typed"
  python3 -I "$here/type.py" "$space/typed" docker exec -it -u person -w /home/person "$on" bash -c "$1" | tee "$space/said"
}
each() { # Runs every line of the input
  local lines line
  mapfile -t lines
  for line in "${lines[@]}"; do run "$line" </dev/null; done
}
guide=docs/operators.md

mkdir "$space/downloads"
for number in "$version" "$next"; do
  mkdir "$space/OS-EDOCSIGN-$number"
  git -C "$repository" archive HEAD | tar -C "$space/OS-EDOCSIGN-$number" -x
  sed -i "s/^  \"version\": \".*\",/  \"version\": \"$number\",/" "$space/OS-EDOCSIGN-$number/package.json"
  tar -C "$space" -czf "$space/downloads/$number.tar.gz" "OS-EDOCSIGN-$number"
done
chmod -R go+rX "$space/downloads"
start_mail
machine first-hour
enter() { # The server that people reach now
  sudo sed -i '/signing\.example\.com/d' /etc/hosts
  echo "$(docker inspect --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$on") signing.example.com" | sudo tee -a /etc/hosts >/dev/null
  docker exec "$on" cat /opt/osedocsign/local-authority.crt >"$space/authority.crt"
}
authority=$space/authority.crt

step 'README: put it on a server. The DNS record is not right yet'
block README.md 'Put it on a server' 'mkdir osedocsign' >"$space/block"
head -n -1 "$space/block" | each
run "$(tail -n 1 "$space/block")" <<TEXT && wrong 'this address cannot have a real certificate'
Web address of the service|$address
Which way|
Name of the mail server|mail.example.com
Its port|2525
User name|signing@example.com
Password for it|$mail_password
Address that the emails|
Do people sign in here|
that will show the signing screens|
Name of that software|My product
Send a test email|operator@example.com
TEXT
grep -q 'cannot be reached yet' "$space/said"
again=$(tr -d '\r' <"$space/said" | sed -n 's/^After that, and as often as you like: //p')
[ "$again" = 'sudo osedocsign install' ] || wrong "the person has to type: $again"
run 'sudo osedocsign status' </dev/null
grep -q 'NOT REACHED' "$space/said"
run 'sudo osedocsign logs caddy' </dev/null

step 'Now it can be reached, with a certificate for tests'
docker exec "$on" sed -i 's/^OSEDOCSIGN_CERTIFICATES=.*/OSEDOCSIGN_CERTIFICATES=local/' /opt/osedocsign/settings/server.env
run "$again" </dev/null
grep -q 'The signing service is ready' "$space/said"
enter
tr -d '\r' <"$space/said" | sed -n 's/^Key: //p' >"$space/shown-key"
[ -s "$space/shown-key" ] || wrong 'no key was shown'

step 'The first user of this server, and another one, cannot read the keys without sudo'
docker exec "$on" useradd --create-home colleague
docker exec "$on" useradd --system --shell /bin/bash program
keys='cat /proc/[0-9]*/environ 2>/dev/null | tr "\\0" "\\n" | grep -a -c -E "^(LINK_KEY|PROOF_SIGNING_KEY|DATABASE_URL|SMTP_PASSWORD|PROXY_SECRET|POSTGRES_PASSWORD|PGPASSWORD)="'
for person in person colleague program 1000:1000 999:999; do
  docker exec -u "$person" "$on" id
  [ "$(docker exec -u "$person" "$on" bash -c "$keys")" = 0 ] || wrong "$person can read keys out of a process"
  docker exec -u "$person" "$on" ls /opt/osedocsign/settings && wrong "$person can look into the folder"
done
[ "$(docker exec "$on" bash -c "$keys")" -ge 7 ] || wrong 'not even the administrator can read them, so this shows nothing'

step 'README: one command for everything'
block README.md 'Put it on a server' 'osedocsign status' | grep -v ' upgrade ' >"$space/block"
grep -v ' export ' "$space/block" | each
run "$(grep ' export ' "$space/block")" <<'TEXT'
Password of the backup|a password for the export
The same again|a password for the export
TEXT
docker exec -u person -w /home/person "$on" cat signing.backup >"$space/signing.backup" || wrong 'the person cannot copy the file'
[ "$(docker exec "$on" stat -c '%U %a' /home/person/signing.backup)" = 'person 600' ] || wrong 'others can read the export'

step 'docs/connect.md: the key that was shown opens the screens'
[ "$(NODE_EXTRA_CA_CERTS=$authority node --dns-result-order=ipv4first -e "
  const headers = { authorization: 'Bearer ' + require('node:fs').readFileSync(process.argv[1], 'utf8').trim(), 'content-type': 'application/json', 'x-signing-account': 'customer-7' };
  const call = (method, path, body) => fetch('$address' + path, { method, headers, body: JSON.stringify(body) });
  (async () => {
    delete headers['x-signing-account'];
    await call('PUT', '/v1/accounts/customer-7', { name: 'Customer Ltd' });
    headers['x-signing-account'] = 'customer-7';
    const answer = await call('POST', '/v1/office-sessions', { person: { id: 'user-42', name: 'Ann Example', email: 'ann@example.com' }, role: 'sender' });
    console.log(answer.ok, new URL((await answer.json()).url).origin);
  })();" "$space/shown-key")" = "true $address" ] || wrong 'the key does not open the screens'

step "$guide: products, addresses and settings"
block "$guide" 'Products, addresses and settings' 'osedocsign products' >"$space/block"
sed -i 's/product "My product" /product "Another product" /; s/nano /ls -l /' "$space/block"
grep -v revoke "$space/block" | each
run 'sudo osedocsign products' </dev/null
run "$(grep revoke "$space/block" | sed "s/KEY_ID/$(grep -o 'key_[a-z0-9]*' "$space/said" | tail -n 1)/")" </dev/null
docker exec -u person "$on" sudo osedocsign new-key 'My product' --scopes accounts:manage,documents:write,requests:write,requests:read | tr -d '\r' | sed -n 's/^Key: //p' >"$space/key"
client sign first

step "$guide: backups"
rm "$space/signing.backup"
docker exec -u person "$on" sudo rm /home/person/signing.backup
block "$guide" Backups 'osedocsign export' >"$space/block"
run "$(sed -n 1p "$space/block")" </dev/null
run "$(sed -n 2p "$space/block")" <<'TEXT'
Password of the backup|a password for the export
The same again|a password for the export
TEXT
run "$(sed -n 3p "$space/block")" <<'TEXT'
Password of the backup|a password for the export
TEXT
grep -q 'The backup is good' "$space/said"
docker exec -u person -w /home/person "$on" cat signing.backup >"$space/signing.backup"

step 'A private key of the operator in the folder, for the number of the older versions'
docker exec "$on" sh -c 'umask 077; printf -- "-----BEGIN PRIVATE KEY-----\n" >/opt/osedocsign/client.key; chown 1000:1000 /opt/osedocsign/client.key
  sed -i "s#:/mail-authority.crt:ro\"#&, \"/opt/osedocsign/client.key:/client.key:ro\"#" /opt/osedocsign/compose.override.yaml; grep client.key /opt/osedocsign/compose.override.yaml'

step "$guide: upgrade, and going back"
run "$(block "$guide" 'Upgrade and going back' 'osedocsign upgrade' | sed "s/VERSION/$next/")" </dev/null
client same first
[ "$(docker exec "$on" stat -c '%u %g %a' /opt/osedocsign/client.key)" = "1000 $service_number 640" ] || wrong 'the key has other rights'
docker exec "$on" docker exec osedocsign-app-1 cat /client.key
docker exec -u 1000:1000 "$on" cat /opt/osedocsign/client.key && wrong 'the first user can read the key'
block "$guide" 'Upgrade and going back' 'sh restore' | sed "s/VERSION/$version/g" >"$space/block"
run "$(sed -n 1p "$space/block")" </dev/null
time=$(grep -o "before-upgrade-from-$version-[0-9a-z]*" "$space/said" | sed 's/.*-//')
run "$(sed -n 2p "$space/block" | sed "s/TIME/$time/")" <<TEXT
to go on|$address
TEXT
run "$(sed -n 3p "$space/block")" <<'TEXT'
to go on|the old server is off
TEXT
client same first
client sign second

step "$guide: failed jobs and deletion"
block "$guide" 'Failed jobs and deletion' 'osedocsign operator' >"$space/block"
run "$(grep retry-failed "$space/block")" </dev/null
run "$(grep reissue-links "$space/block")" </dev/null
client sign third
for _ in $(seq 1 60); do
  run 'sudo osedocsign status' </dev/null >/dev/null
  if grep -q '^0 emails, 0 webhook' "$space/said"; then break; fi
  sleep 1
done
id=$(jq -r .id "$space/second.json")
account=$(docker exec "$on" docker exec osedocsign-db-1 psql -U postgres -d osedocsign -Atc "SELECT account_id FROM esign.requests WHERE id='$id'")
run "$(grep delete-request "$space/block" | sed "s/ACCOUNT_ID/$account/; s/REQUEST_ID/$id/")" <<TEXT
Type the record ID|$id
TEXT
client status second not_found

step "$guide: a second installation, and remove only that one"
remove() { # FOLDER: the blocks of the guide in one terminal
  # The name of the folder is the only thing that the person has to fill in.
  block "$guide" 'Remove an installation' 'FOLDER_TO_DELETE' | sed "s#FOLDER_TO_DELETE#$1#" >"$space/remove"
  block "$guide" 'Remove an installation' 'export last.backup' >>"$space/remove"
  block "$guide" 'Remove an installation' 'rm -rf' >>"$space/remove"
  run "$(<"$space/remove")" <<'TEXT'
Password of the backup|a password for the export
The same again|a password for the export
TEXT
  docker exec -u person -w /home/person "$on" ls -l last.backup || wrong 'the last export is gone'
  docker exec "$on" rm /home/person/last.backup
  left=$(docker exec "$on" sh -c "docker ps --all --quiet --filter label=com.docker.compose.project=$2; docker volume ls --quiet --filter label=com.docker.compose.project=$2
    docker network ls --quiet --filter label=com.docker.compose.project=$2; docker image ls --quiet $2; ls -d $1 2>/dev/null" || true)
  [ -z "$left" ] || wrong "this is left: $left"
}
override "$space/for-second" usual-ports
docker exec "$on" mkdir /opt/second
sed 's/host-gateway/172.17.0.1/' "$space/for-second/compose.override.yaml" | docker exec -i "$on" sh -c 'cat >/opt/second/compose.override.yaml'
answers_for "$space/second-answers" 'PRODUCT=Second product'
docker exec -i "$on" sh -c 'cat >/home/person/answers' <"$space/second-answers"
run "sudo bash osedocsign-download/server/osedocsign.sh $(grep -o 'install --name second [^`]*' "$repository/$guide") --answers answers" </dev/null
remove /opt/second second
run 'sudo osedocsign status' </dev/null
grep -q "Version $version" "$space/said" || wrong 'the first installation was removed too'
client sign fourth

step "$guide: remove the installation"
remove /opt/osedocsign osedocsign
left=$(docker exec "$on" sh -c 'docker ps --all --quiet; docker volume ls --quiet; docker image ls --format "{{.Repository}}" | grep osedocsign; docker network ls --format "{{.Name}}" | grep osedocsign; ls -d /opt/osedocsign /usr/local/bin/osedocsign 2>/dev/null' || true)
[ -z "$left" ] || wrong "this is left: $left"
docker rm --force --volumes first-hour >/dev/null

step "$guide: restore on an empty server"
on=second-hour
machine "$on"
head -n -1 <(block README.md 'Put it on a server' 'mkdir osedocsign') | each
docker exec -i -u person -w /home/person "$on" sh -c 'cat >signing.backup' <"$space/signing.backup"
run "$(block "$guide" 'Restore on an empty server' 'sh restore') --local" <<'TEXT'
Password of the backup|a password for the export
TEXT
enter
client same first
run "$(block "$guide" 'Restore on an empty server' 'send-waiting')" <<'TEXT'
to go on|the old server is off
TEXT
client sign last
