# shellcheck shell=bash
# Helpers for the checks of server/osedocsign.sh. Each scenario is a file beside this one and runs on a machine of its own.
set -Eeuo pipefail
trap 'echo "FAILED in line $LINENO of ${BASH_SOURCE[0]##*/}: $BASH_COMMAND" >&2' ERR
umask 077
here=$(readlink -f "$(dirname "${BASH_SOURCE[0]}")")
repository=$(readlink -f "$here/../../..")
space=${RUNNER_TEMP:?}/server-check
address=https://signing.example.com
mkdir -p "$space/tools"
secrets=$space/secrets
output=$space/output
: >"$secrets"
: >"$output"

step() { echo; echo "== $*"; }
wrong() { echo "WRONG: $*" >&2; exit 1; }

# --- a mail provider with encryption, a certificate and a login ---
mail_password="a\$b#c'd\"e\\f g\`h"
start_mail() {
  local hash
  mkdir -m 755 "$space/mail"
  (
    umask 022
    cd "$space/mail"
    openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj '/CN=Test authority' -keyout ca.key -out ca.crt 2>/dev/null
    openssl req -newkey rsa:2048 -nodes -subj '/CN=mail.example.com' -keyout server.key -out server.csr 2>/dev/null
    openssl x509 -req -days 2 -in server.csr -CA ca.crt -CAkey ca.key -CAcreateserial -extfile <(echo 'subjectAltName=DNS:mail.example.com') -out server.crt 2>/dev/null
    hash=$(docker run --rm -i caddy:2 caddy hash-password <<<"$mail_password" | tail -n 1)
    printf 'signing@example.com:%s\n' "$hash" >auth
    chmod 644 ./*
  )
  docker run -d --name test-mail -p 2525:1025 -p 127.0.0.1:8025:8025 -v "$space/mail:/tls:ro" -e MP_DATABASE=/mailpit.db -e MP_SMTP_TLS_CERT=/tls/server.crt -e MP_SMTP_TLS_KEY=/tls/server.key \
    -e MP_SMTP_REQUIRE_STARTTLS=true -e MP_SMTP_AUTH_FILE=/tls/auth axllent/mailpit:v1.27.8 >/dev/null
  printf '%s\n' "$mail_password" >>"$secrets"
}
# How many emails there are, or how many for one address.
mails() { curl --fail --silent http://127.0.0.1:8025/api/v1/messages?limit=500 | jq --arg to "${1:-}" '[.messages[].To[].Address|select($to=="" or .==$to)]|length'; }

everything_sent() { # Waits until the service has nothing left to send
  for _ in $(seq 1 60); do
    if grep -q '^0 emails, 0 webhook messages' <<<"$(server status 2>&1)"; then return; fi
    sleep 1
  done
  wrong 'emails are still waiting'
}

# What a host with a mail server of its own authority would add, and the way to the test server.
override() { # FOLDER [usual-ports]
  mkdir -p "$1"
  cat >"$1/compose.override.yaml" <<YAML
x-mail: &mail
  extra_hosts: ["mail.example.com:host-gateway"]
  environment: { NODE_EXTRA_CA_CERTS: /mail-authority.crt }
  volumes: ["$space/mail/ca.crt:/mail-authority.crt:ro"]
services:
  app: *mail
  tools: *mail
YAML
  # Some of these machines have a program of GitHub on 127.0.0.2:443. Docker cannot open the port for all addresses then.
  if [ "${2:-}" != usual-ports ] && grep -q '127\.0\.0\.2:443' <<<"$(ss -Hltn 'sport = :443')"; then
    cat >>"$1/compose.override.yaml" <<'YAML'
  caddy:
    ports: !override ["127.0.0.1:80:80", "127.0.0.1:443:443"]
YAML
  fi
}
answers_for() { # FILE [more lines]
  printf '%s\n' "ADDRESS=$address" SMTP_HOST=mail.example.com SMTP_PORT=2525 SMTP_USER=signing@example.com "SMTP_PASSWORD=$mail_password" \
    SMTP_FROM=signing@example.com "${@:2}" >"$1"
}

# --- the script, as on a server that has only Docker ---
# Programs of this machine that a server may not have. Using one is a mistake in the script. (Docker itself looks for git when it builds.)
for name in node pnpm npm jq openssl psql pg_dump python3 python perl; do
  printf '#!/bin/sh\necho "%s" >>"%s/used-tools"\nexit 127\n' "$name" "$space" >"$space/tools/$name"
  chmod 755 "$space/tools/$name"
done
server() { PATH="$space/tools:$PATH" bash "${script:-$folder/osedocsign}" "$@" </dev/null > >(tee -a "$output") 2> >(tee -a "$output" >&2); }
first() { script=${first_source:-$repository}/server/osedocsign.sh server --folder "$folder" "$@"; }
# Runs a command that must fail, and must say why.
refuses() {
  local expected=$1 said
  shift
  if said=$("$@" 2>&1); then wrong "accepted: $* ($said)"; fi
  grep -q -- "$expected" <<<"$said" || wrong "another message for $*: $said"
  echo "refused as it should: $expected"
}

# A block of commands in the guide: the first one after the heading that has the text.
block() { # FILE HEADING TEXT
  awk -v heading="$2" -v text="$3" '
    /^```/ { if (code) { if (wanted && index(all, text)) { printf "%s", all; found = 1; exit } code = 0 } else { code = 1; all = "" } next }
    /^#/ && !code { wanted = ($0 ~ "^#+ " heading "$") }
    code { all = all $0 "\n" }
    END { if (!found) exit 1 }' "$repository/$1" || wrong "the guide has no block with $3 under $2"
}

# --- watching for secrets ---
start_watch() {
  # The output of the watcher itself may belong to this user.
  # shellcheck disable=SC2024
  sudo -b python3 -I "$here/watch.py" "$space/seen" "$space/stop-watching" >"$space/watch.log" 2>&1
  timeout 10 bash -c "until [ -s '$space/seen' ]; do sleep 0.1; done"
}
remember_secrets() { # The values that must be seen nowhere
  sed -n -E 's/^(LINK_KEY|WEBHOOK_ENCRYPTION_KEY|PROOF_SIGNING_KEY|POSTGRES_PASSWORD)=//p; s#^(ADMIN_)?DATABASE_URL=postgres://[^:]*:([^@]*)@.*#\2#p' "$1"/service.env "$1"/admin.env >>"$secrets"
}
end_watch() {
  local product_keys=$1 found
  touch "$space/stop-watching"
  timeout 20 bash -c "until [ -e '$space/seen.complete' ]; do sleep 0.2; done" || { cat "$space/watch.log"; wrong 'the watcher stopped'; }
  sort -u "$secrets" -o "$secrets"
  [ "$(wc -l <"$secrets")" -ge 7 ] || wrong 'too few secrets to look for'
  # It saw the commands that handle them, so finding nothing means something.
  for found in 'dist/cli/index.js new-settings' 'dist/cli/index.js prepare-database' 'pg_dump'; do grep -a -q -F "$found" "$space/seen" || wrong "the watcher did not see $found"; done
  if sudo grep -a -F -f "$secrets" "$space/seen"; then wrong 'a secret was in a process list or in a log of Docker'; fi
  if grep -a -E 'esk_[A-Za-z0-9_-]{20}' "$space/seen"; then wrong 'a product key was in a process list or in a log of Docker'; fi
  sed "$product_keys" "$output" >"$output.rest"
  if grep -F -f "$secrets" "$output.rest" "$folder/build.log"; then wrong 'a secret was in the output'; fi
  if grep -E 'esk_[A-Za-z0-9_-]{20}' "$output.rest" "$folder/build.log"; then wrong 'a product key was shown where it should not be'; fi
  echo 'No secret was seen in a process list, a log or the output'
}

# --- other users of this computer ---
# The first person of a server, what "useradd --system" gives first (PostgreSQL has it in its image), nobody, two more that images use, and the
# number of the service itself. That one can read the service, which shows that looking works and why nobody may have it.
service_number=61071
other_numbers=(1000 999 65534 101 70 "$service_number")
start_others() {
  local number
  # Each of them must be able to read a container of its own number, or else finding nothing would mean nothing.
  for number in "${other_numbers[@]}"; do docker run -d --name "test-user-$number" --user "$number:$number" caddy:2 sleep 86400 >/dev/null; done
  # A program of the system with number 999 that may open ports below 1024, and a container that only such a program can read.
  docker run -d --name test-user-999b --entrypoint setpriv postgres:16-trixie --reuid=999 --regid=999 --clear-groups --inh-caps=-all,+net_bind_service --ambient-caps=-all,+net_bind_service sleep 86400 >/dev/null
  # shellcheck disable=SC2024
  sudo -b python3 -I "$here/others.py" "$space/others" "$space/stop-others" "${other_numbers[@]}" 999b >"$space/others.log" 2>&1
  timeout 10 bash -c "until [ -s '$space/others' ]; do sleep 0.1; done"
}
end_others() { # [WORDS of a command that it must have seen]...
  local number id words
  sleep 1
  touch "$space/stop-others"
  timeout 60 bash -c "until [ -e '$space/others.complete' ]; do sleep 0.2; done" || { cat "$space/others.log"; wrong 'looking as other users stopped'; }
  [ "$(<"$space/others.complete")" = good ] || { cat "$space/others.log"; wrong 'looking as other users stopped'; }
  cp "$space/others" "$space/others.rest"
  for number in "${other_numbers[@]}" 999b; do
    id=$(docker inspect --format '{{slice .Id 0 12}}' "test-user-$number")
    for words in environ root cwd fd; do grep -q "^$number $words $id " "$space/others" || wrong "user $number could not even read its own container ($words)"; done
    sed -i "/^[0-9b]* [a-z]* $id /d" "$space/others.rest"
  done
  if grep "^999 [a-z]* $id " "$space/others" | grep -v ' seen '; then wrong 'the right of a program makes no difference, so this shows nothing'; fi
  for words in 'dist/index.js serve' 'postgres' 'caddy run' '/backup.sh daily' "$@"; do grep -q "^1000 seen .*$words" "$space/others" || wrong "no process with $words was seen"; done
  grep -q "^$service_number environ .*dist/index.js serve" "$space/others" || wrong 'the service does not run with its own number'
  if grep -v -e '^[0-9b]* seen ' -e "^$service_number " "$space/others.rest"; then wrong 'another user of this computer can read a container'; fi
  # Whatever runs in a container of the service belongs to it, also a small command. A process that is just starting or ending has no words for a moment.
  ours=$(sed -n "s/^$service_number [a-z]* \([0-9a-f]\{12\}\) .*node .*/\1/p" "$space/others.rest" | sort -u)
  if grep "^$service_number " "$space/others.rest" | grep -v -e ' seen ' -e ' [0-9a-f]\{12\} $' | grep -v -F "$ours"; then wrong 'something else runs with the number of the service'; fi
  if getent passwd "$service_number" || getent group "$service_number"; then wrong 'somebody has this number here'; fi
  # And the folder, for everybody who is not its owner.
  for number in "${other_numbers[@]}"; do
    if sudo setpriv --reuid="$number" --regid="$number" --clear-groups find "$folder" -mindepth 1 2>/dev/null | grep .; then wrong "user $number can look into the folder"; fi
  done
  if find "$folder" -path "$folder/versions" -prune -o -type f -perm /077 ! -name osedocsign ! -name compose.override.yaml ! -name adapter.mjs -print | grep .; then wrong 'these files are open to others'; fi
  echo 'No other user of this computer could read a container or a file'
}
no_foreign_tools() { [ ! -e "$space/used-tools" ] || wrong "the script used: $(sort -u "$space/used-tools" | tr '\n' ' ')"; }

# --- using the service from outside ---
client() { NODE_EXTRA_CA_CERTS=${authority:-$folder/local-authority.crt} BASE_URL=$address SPACE=$space node --dns-result-order=ipv4first "$here/client.mjs" "$@"; }
# shellcheck disable=SC2120 # The checks that read this file give them.
product_key() { # [PRODUCT] [SCOPE]: a key that may do what the test does, and one thing more. Into $space/key
  server new-key "${1:-My product}" --scopes accounts:manage,documents:write,requests:write,requests:read,webhooks:manage,sessions:create${2:+,$2} | sed -n 's/^Key: //p' >"$space/key"
  [ -s "$space/key" ] || wrong 'no key was shown'
}

install_first() { # Starts the service with own certificates and one product
  folder=$space/server
  echo "127.0.0.1 signing.example.com" | sudo tee -a /etc/hosts >/dev/null
  start_mail
  override "$folder"
  answers_for "$space/answers" 'PRODUCT=My product' "$@"
  first install --answers "$space/answers" --local
  product_key
}

# Makes the daily backup forget today and look again.
daily_again() {
  rm -f "$folder"/backups/daily-*.backup
  for day in "$@"; do echo old >"$folder/backups/daily-202601${day}t020000z.backup"; done
  docker restart osedocsign-backup-1 >/dev/null
}

# Removes everything of an installation, like the loss of the server.
lose_server() { # PROJECT [with-folder]
  docker ps --all --quiet --filter "label=com.docker.compose.project=$1" | xargs -r docker rm --force >/dev/null
  docker volume ls --quiet --filter "label=com.docker.compose.project=$1" | xargs -r docker volume rm >/dev/null
  docker network ls --quiet --filter "label=com.docker.compose.project=$1" | xargs -r docker network rm >/dev/null
  # A backup that was cut off leaves files of root.
  if [ "${2:-}" = with-folder ]; then sudo rm -rf "$folder"; fi
}
