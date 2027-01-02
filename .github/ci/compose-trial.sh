#!/usr/bin/env bash
# The local trial in the hands of somebody who stops it, changes a setting, has a busy port or starts it twice. The trial has to run.
set -Eeuo pipefail
trap 'echo "FAILED in line $LINENO: $BASH_COMMAND" >&2' ERR
space=$(mktemp -d)
step() { echo; echo "== $*"; }
wrong() { echo "WRONG: $*" >&2; docker compose ps --all >&2; docker compose logs --tail 30 app mail >&2; exit 1; }
new_key() {
  local account
  account=$(docker compose exec -T app node dist/index.js create-account 'Restart trial')
  API_KEY=$(docker compose exec -T app node dist/index.js create-key "$account" 'Restart trial' documents:write,documents:read,requests:write,requests:read | jq -er .plaintext)
  export API_KEY
}
ready() { timeout 90 bash -c "until curl --fail --silent '${BASE_URL:-http://localhost:3000}/readyz' >/dev/null; do sleep 1; done" || wrong 'the service does not answer'; }
mails() { curl --fail --silent --max-time 5 "${MAIL_URL:-http://localhost:8025}/api/v1/messages?limit=500" | jq --arg to "${1:-}" '[.messages[].To[].Address|select($to=="" or .==$to)]|length'; }
turn=0
email_arrives() {
  local to
  ready
  turn=$((turn + 1)) to=person$turn@example.com
  node examples/outside-client/send.mjs dist/demo/original.pdf "$to" >/dev/null
  for _ in $(seq 1 60); do
    if [ "$(mails "$to" || true)" = 1 ]; then echo "An email arrived after: $*"; return; fi
    sleep 1
  done
  wrong "no email arrived after: $*"
}
emails_stay() { [ "$(mails)" -ge "$1" ] || wrong 'emails from before are gone'; }
health() { docker inspect --format '{{.State.Health.Status}}' "$(docker compose ps --all --quiet "$1")"; }
becomes() { # SERVICE healthy|unhealthy
  for _ in $(seq 1 100); do if [ "$(health "$1")" = "$2" ]; then echo "$1 is $2"; return; fi; sleep 1; done
  wrong "$1 is $(health "$1") and not $2"
}
documents() { docker compose exec -T db psql -U postgres -d osedocsign -Atc 'SELECT count(*) FROM esign.documents'; }

step 'Stop, restart and a changed setting'
new_key
email_arrives 'the first start'
docker compose restart app
email_arrives 'docker compose restart app'
docker compose stop app
docker compose up -d app
email_arrives 'docker compose stop app, up -d app'
before=$(mails) mail=$(docker compose ps --quiet mail)
sed -i 's#^OFFICE_FRAME_ORIGINS=.*#&,http://localhost:4100#' .env
docker compose up -d app
docker compose exec -T app printenv OFFICE_FRAME_ORIGINS | grep -q 4100
email_arrives 'a changed setting, docker compose up -d app'
[ "$(docker compose ps --quiet mail)" = "$mail" ] || wrong 'the mail catcher was made again'
container=$(docker compose ps --quiet app)
started=$(docker inspect --format '{{.State.StartedAt}}' "$container")
sudo kill -9 "$(docker inspect --format '{{.State.Pid}}' "$container")"
timeout 60 bash -c "until [ \"\$(docker inspect --format '{{.State.StartedAt}}{{.State.Running}}' $container)\" != '${started}true' ] && [ \"\$(docker inspect --format '{{.State.Running}}' $container)\" = true ]; do sleep 1; done"
email_arrives 'a crash of the service'
docker compose restart mail
email_arrives 'docker compose restart mail'
docker compose down
docker compose up -d
email_arrives 'docker compose down, up -d'
emails_stay "$before"

step 'Docker says when the mail catcher cannot be reached'
becomes mail healthy
becomes app healthy
docker network disconnect "$(docker inspect --format '{{range $name, $one := .NetworkSettings.Networks}}{{$name}}{{end}}' "$(docker compose ps --quiet mail)")" "$(docker compose ps --quiet mail)"
becomes mail unhealthy
becomes app unhealthy
docker compose up -d --force-recreate mail
becomes mail healthy
becomes app healthy
email_arrives 'the mail catcher is back'

step 'From the trial of 0.16.0, where the mail catcher was lost with every restart'
cat >"$space/before.yaml" <<'YAML'
services:
  app:
    entrypoint: !override ["node", "dist/index.js"]
    environment: { SMTP_HOST: localhost }
    healthcheck: { disable: true }
    ports: !override ["127.0.0.1:3000:3000", "127.0.0.1:8025:8025"]
    depends_on: !override { db: { condition: service_healthy } }
  mail:
    network_mode: "service:app"
    restart: "no"
    ports: !reset []
    healthcheck: !reset null
    depends_on: !override [app]
YAML
old() { docker compose -f compose.yaml -f "$space/before.yaml" "$@"; }
docker compose rm --stop --force app mail
old up -d app mail
email_arrives 'starting the trial as it was before'
old stop app
old up -d app
ready
if mails >/dev/null; then wrong 'the old trial kept its emails, so these checks show nothing'; fi
[ "$(health mail)" = healthy ] || echo "The old mail catcher is $(health mail)"
echo 'The old trial has lost its mail catcher, as people saw it'
awk '/^```/ { if (code && index(all, "git pull")) { printf "%s", all; exit } code = !code; all = ""; next } code { all = all $0 "\n" }' README.md | grep -v '^git pull$' >"$space/update"
[ "$(wc -l <"$space/update")" -ge 3 ] || wrong 'the README has no block for the update'
(unset API_KEY; bash -e "$space/update")
email_arrives 'the update in the README'

step 'A second trial: both ports are taken'
grep -x "COMPOSE_PROJECT_NAME=$(docker compose config --format json | jq -r .name)" .env || wrong 'the first trial does not know its name'
trial=$PWD
git worktree add --quiet --detach "$space/second" HEAD
cd "$space/second"
export COMPOSE_PROJECT_NAME=second-trial
SECONDS=0
if said=$(bash scripts/compose-demo.sh 2>&1); then wrong 'it started on ports that are taken'; fi
echo "$said"
[ "$SECONDS" -lt 30 ] || wrong 'it took too long to notice'
for word in 'port 3000 is taken' 'port 8025 is taken' 'TRIAL_PORT=3100 TRIAL_MAIL_PORT=8125 bash'; do grep -q "$word" <<<"$said" || wrong "it does not say: $word"; done
[ ! -e .env ] && [ ! -e node_modules ] && [ -z "$(docker volume ls --quiet --filter label=com.docker.compose.project=second-trial)" ] || wrong 'something was made'
if said=$(TRIAL_PORT=3100 TRIAL_MAIL_PORT=3100 bash scripts/compose-demo.sh 2>&1); then wrong 'one port for both'; fi
grep -q 'must be different' <<<"$said"

step 'A start that fails half-way, also when somebody deletes .env after it'
mkdir "$space/fails"
printf '#!/bin/sh\nif [ "$1 $2" = "compose build" ]; then echo "No network for the build" >&2; exit 1; fi\nexec %s "$@"\n' "$(command -v docker)" >"$space/fails/docker"
chmod 755 "$space/fails/docker"
for _ in 1 2; do
  rm -f .env
  if PATH="$space/fails:$PATH" TRIAL_PORT=3100 TRIAL_MAIL_PORT=8125 bash scripts/compose-demo.sh >"$space/said" 2>&1; then wrong 'the build did not fail'; fi
  tail -n 1 "$space/said" | grep 'No network for the build' || { cat "$space/said"; wrong 'it failed in another place'; }
done
keys=$(sha256sum .env)
bash scripts/compose-demo.sh
[ "$(sha256sum .env)" = "$keys" ] || wrong 'the keys changed'

step 'Another port later. The documents stay'
unset BASE_URL
was=$(documents) keys=$(grep KEY= .env)
[ "$was" -ge 1 ]
TRIAL_PORT=3200 bash scripts/compose-demo.sh
[ "$(documents)" -gt "$was" ] || wrong 'documents are gone'
[ "$(grep KEY= .env)" = "$keys" ] || wrong 'the keys changed'
export BASE_URL=http://localhost:3200 MAIL_URL=http://localhost:8125
new_key
email_arrives 'another port'
if curl --silent --max-time 5 http://localhost:3100/readyz; then wrong 'the old port is still in use'; fi

step 'Without .env nothing happens to a trial that has documents'
mv .env "$space/env"
was=$(docker ps --quiet --no-trunc | sort | sha256sum)
if said=$(TRIAL_PORT=3200 TRIAL_MAIL_PORT=8125 bash scripts/compose-demo.sh 2>&1); then wrong 'it made new keys for old documents'; fi
echo "$said"
grep -q 'export COMPOSE_PROJECT_NAME=second-trial-2' <<<"$said" && [ ! -e .env ] && [ "$(docker ps --quiet --no-trunc | sort | sha256sum)" = "$was" ] || wrong 'something was changed'
printf 'DATABASE_URL=postgres://a:b@127.0.0.1/other\n' >.env
if said=$(bash scripts/compose-demo.sh 2>&1); then wrong 'it used the file of somebody else'; fi
grep -q 'was not made by this script' <<<"$said"
rm .env

step 'The advice that it gives, and then the same in another terminal'
docker compose -p second-trial ps --quiet db >"$space/id"
passwords() { docker exec "$(<"$space/id")" psql -U postgres -Atc "SELECT rolname,rolpassword FROM pg_authid WHERE rolname LIKE 'osedocsign%' ORDER BY 1"; }
passwords >"$space/passwords"
[ "$(wc -l <"$space/passwords")" = 2 ]
half() { if PATH="$space/fails:$PATH" TRIAL_PORT=3300 TRIAL_MAIL_PORT=8325 "$@" bash scripts/compose-demo.sh >"$space/said" 2>&1; then wrong 'the build did not fail'; fi; }
half env COMPOSE_PROJECT_NAME=second-trial-2
grep 'No network for the build' "$space/said" || { cat "$space/said"; wrong 'it failed in another place'; }
half env -u COMPOSE_PROJECT_NAME
grep 'No network for the build' "$space/said" || { cat "$space/said"; wrong 'it failed in another place'; }
[ -z "$(docker volume ls --quiet --filter label=com.docker.compose.project=second)" ] || wrong 'the name was forgotten'
half env COMPOSE_PROJECT_NAME=second-trial
grep 'The trial in this folder is called second-trial-2' "$space/said" || { cat "$space/said"; wrong 'it took another name'; }
docker compose -p second-trial-2 down --volumes
# A file .env with other keys, and nothing in it that says for which trial.
sed -i '/^COMPOSE_PROJECT_NAME=/d' .env
half env COMPOSE_PROJECT_NAME=second-trial
grep 'its keys are not in the file' "$space/said" || { cat "$space/said"; wrong 'it used the keys of another trial'; }
passwords | diff "$space/passwords" - || wrong 'the trial from before has other passwords now'
mv "$space/env" .env
docker compose down --volumes
cd "$trial"
git worktree remove --force "$space/second"
