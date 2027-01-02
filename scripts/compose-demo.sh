#!/usr/bin/env bash
# The local trial. Run it again at any time: it goes on with the keys in .env and keeps every document.
# TRIAL_PORT and TRIAL_MAIL_PORT choose other ports than 3000 and 8025, and stay in .env for later.
set -euo pipefail
stop() { printf '%s\n' "$@" >&2; exit 1; }
from_env() { if [ -e .env ]; then sed -n "s/^$1=//p" .env | tr -d '\r' | tail -n 1; fi; }
# Compose asks for these values even when it only has to look.
look() {
  if [ -e .env ]; then docker compose "$@"
  else POSTGRES_PASSWORD=none DATABASE_URL=none PROOF_SIGNING_KEY=none LINK_KEY=none WEBHOOK_ENCRYPTION_KEY=none SMTP_FROM=none docker compose "$@"; fi
}
superuser() { look exec -T db psql -X -q -A -t -v ON_ERROR_STOP=1 -U postgres "$@"; }

look version >/dev/null && docker info >/dev/null || stop 'Docker with Compose must run before the trial starts.'
if [ -e .env ]; then
  case $(from_env DATABASE_URL) in
    postgres://osedocsign:*@db:5432/osedocsign) ;;
    *) stop 'The file .env here was not made by this script, so nothing was changed. Use a new folder for the trial.' ;;
  esac
  # These keys belong to one trial. Under another name they would be used for the database of another one.
  name=$(from_env COMPOSE_PROJECT_NAME)
  if [ -n "$name" ] && [ "${COMPOSE_PROJECT_NAME:-$name}" != "$name" ]; then
    stop "The trial in this folder is called $name, and COMPOSE_PROJECT_NAME says $COMPOSE_PROJECT_NAME. Nothing was changed." \
      'Use another folder for another trial, or type this first: unset COMPOSE_PROJECT_NAME'
  fi
fi

# --- two free ports, before anything is built ---
port=${TRIAL_PORT:-$(from_env TRIAL_PORT)} port=${port:-3000}
mail_port=${TRIAL_MAIL_PORT:-$(from_env TRIAL_MAIL_PORT)} mail_port=${mail_port:-8025}
for number in "$port" "$mail_port"; do
  [[ $number =~ ^[1-9][0-9]{0,4}$ ]] && ((number <= 65535)) || stop "This is not a port: $number"
done
[ "$port" != "$mail_port" ] || stop "TRIAL_PORT and TRIAL_MAIL_PORT must be different, and both are $port."
# The trial itself may run already. Before 0.17.0 the service had both ports.
ours=" $(for place in 'app 3000' 'app 8025' 'mail 8025'; do
  # shellcheck disable=SC2086 # Two words.
  look port $place 2>/dev/null | sed 's/.*://' || true
done | tr '\n' ' ') "
taken='' advice=''
for setting in "TRIAL_PORT $port" "TRIAL_MAIL_PORT $mail_port"; do
  read -r name number <<<"$setting"
  if [[ $ours == *" $number "* ]]; then advice+=" $name=$number"; continue; fi
  # A program can have the port for one kind of address only, and then opening it is no proof on Windows.
  if ! node - "$number" <<'JS'
const { connect, createServer } = require('node:net'), port = Number(process.argv[2]);
const answers = host => new Promise(done => {
  const socket = connect({ host, port, timeout: 1000 });
  for (const [event, taken] of [['connect', true], ['error', false], ['timeout', false]]) socket.on(event, () => { socket.destroy(); done(taken); });
});
const opens = () => new Promise(done => { const server = createServer().on('error', () => done(false)).listen(port, '127.0.0.1', () => server.close(() => done(true))); });
(async () => process.exit(await answers('127.0.0.1') || await answers('::1') || !await opens() ? 3 : 0))();
JS
  then taken=yes advice+=" $name=$((number + 100))"; echo "The port $number is taken by another program on this computer." >&2
  else advice+=" $name=$number"; fi
done
if [ -n "$taken" ]; then
  stop 'Nothing was changed. End that program, or choose another port that is free, for example:' "  ${advice# } bash scripts/compose-demo.sh"
fi

# --- a database that is there already: only with its own keys, or while it is empty ---
app_password=$(from_env DATABASE_URL) admin_password=$(from_env ADMIN_DATABASE_URL)
app_password=${app_password#*://*:} app_password=${app_password%@db:5432/osedocsign}
admin_password=${admin_password#*://*:} admin_password=${admin_password%@db:5432/osedocsign}
project=$(look config --format json | node -e "let all='';process.stdin.on('data',part=>all+=part).on('end',()=>console.log(JSON.parse(all).name))")
if [ -n "$(docker volume ls --quiet --filter "label=com.docker.compose.project=$project" --filter label=com.docker.compose.volume=database)" ]; then
  ran=$(look ps --quiet --status running db)
  if [ -z "$ran" ]; then look up -d --wait db; fi
  # This only reads. Before the first migration nothing is in there that somebody could miss.
  found=$(superuser -c "SELECT 1 FROM pg_database WHERE datname='osedocsign'" </dev/null)
  if [ -n "$found" ]; then found=$(superuser -d osedocsign -c "SELECT to_regclass('esign.accounts')" </dev/null); fi
  # By its name in the network, because PostgreSQL asks for no password on 127.0.0.1.
  if [ -n "$found" ] && { [ ! -e .env ] || ! PGPASSWORD=$app_password look exec -T -e PGPASSWORD db psql -X -q -w -h db -U osedocsign -d osedocsign -c 'SELECT 1' </dev/null >/dev/null 2>&1; }; then
    if [ -z "$ran" ]; then look stop db; fi
    stop "There is a trial named $project with a database already, and its keys are not in the file .env of this folder. Nothing was changed." \
      'Put its own .env back, or start another trial beside it, in a new folder or after you moved this .env away:' "  export COMPOSE_PROJECT_NAME=$project-2" '  bash scripts/compose-demo.sh'
  fi
fi

pnpm install --frozen-lockfile
pnpm build
umask 077
if [ ! -e .env ]; then
  # Generate throwaway credentials without printing them. The file is there as a whole or not at all.
  node > .env.new <<'JS'
const { randomBytes } = require('node:crypto'), password = () => randomBytes(24).toString('hex'), key = () => randomBytes(32).toString('base64');
console.log(`POSTGRES_PASSWORD=${password()}
DATABASE_URL=postgres://osedocsign:${password()}@db:5432/osedocsign
ADMIN_DATABASE_URL=postgres://osedocsign_migrator:${password()}@db:5432/osedocsign
LINK_KEY=${key()}
WEBHOOK_ENCRYPTION_KEY=${key()}
PROOF_SIGNING_KEY=${key()}
SMTP_FROM=signing@example.com
OFFICE_FRAME_ORIGINS=http://localhost:4000`);
JS
  mv .env.new .env
fi
# In another terminal the name must be the same.
if [ -n "${COMPOSE_PROJECT_NAME:-}" ] && [ -z "$(from_env COMPOSE_PROJECT_NAME)" ]; then printf 'COMPOSE_PROJECT_NAME=%s\n' "$COMPOSE_PROJECT_NAME" >> .env; fi
if [ "$port" != "$(from_env TRIAL_PORT)" ] || [ "$mail_port" != "$(from_env TRIAL_MAIL_PORT)" ]; then
  # The address follows the port. Files from before 0.17.0 have it as a line of its own.
  sed -E '/^(TRIAL_PORT|TRIAL_MAIL_PORT)=/d; /^BASE_URL=http:\/\/localhost:[0-9]+\r?$/d' .env > .env.new
  printf 'TRIAL_PORT=%s\nTRIAL_MAIL_PORT=%s\n' "$port" "$mail_port" >> .env.new
  mv .env.new .env
fi
unset BASE_URL

docker compose up -d --wait db
# Everything here can be done twice, and a new .env has new passwords. The passwords go through the input, so that they are in no list of processes.
app_password=$(from_env DATABASE_URL) admin_password=$(from_env ADMIN_DATABASE_URL)
app_password=${app_password#*://*:} app_password=${app_password%@db:5432/osedocsign}
admin_password=${admin_password#*://*:} admin_password=${admin_password%@db:5432/osedocsign}
[[ $app_password =~ ^[0-9a-f]+$ && $admin_password =~ ^[0-9a-f]+$ ]] || stop 'The passwords of the database in .env are not the ones that this script made.'
superuser <<SQL
SELECT 'CREATE ROLE '||name FROM unnest(ARRAY['osedocsign','osedocsign_migrator']) name WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=name)
\gexec
ALTER ROLE osedocsign LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD '$app_password';
ALTER ROLE osedocsign_migrator LOGIN NOSUPERUSER BYPASSRLS PASSWORD '$admin_password';
SELECT 'CREATE DATABASE osedocsign OWNER osedocsign_migrator' WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname='osedocsign')
\gexec
SQL
ADMIN_DATABASE_URL=$(from_env ADMIN_DATABASE_URL)
export ADMIN_DATABASE_URL
docker compose build app
docker compose stop app
docker compose run --rm -e ADMIN_DATABASE_URL app migrate
unset ADMIN_DATABASE_URL
docker compose up -d app mail

export BASE_URL="http://localhost:$port" MAIL_URL="http://localhost:$mail_port"
for address in "$BASE_URL/readyz" "$MAIL_URL/readyz"; do
  for _ in $(seq 1 60); do
    if curl --fail --silent "$address" >/dev/null; then break; fi
    sleep 1
  done
  curl --fail --silent "$address" >/dev/null || stop "$address does not answer. See: docker compose logs"
done

account_id=$(docker compose exec -T app node dist/index.js create-account "Test account")
key_result=$(docker compose exec -T app node dist/index.js create-key "$account_id" "Test key" documents:write,documents:read,requests:write,requests:read,webhooks:manage)
API_KEY=$(node -e "process.stdin.on('data', b => console.log(JSON.parse(b).plaintext))" <<<"$key_result")
unset key_result
export API_KEY
node examples/outside-client/compose-demo.mjs
unset API_KEY
echo
echo "The trial runs. The service: $BASE_URL    The emails: $MAIL_URL"
if [ "$port" != 3000 ] || [ "$mail_port" != 8025 ]; then
  echo 'For the examples in the README, type this first, and use these ports wherever the README has 3000 and 8025:'
  echo "  export BASE_URL=$BASE_URL SIGNING_URL=$BASE_URL MAIL_URL=$MAIL_URL"
fi
