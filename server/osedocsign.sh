#!/usr/bin/env bash
# Install, back up, restore and upgrade one signing service on a Linux server that has only Docker.
# Everything lives in one folder. This script starts containers and moves files; the work itself is done by commands of the service.
set -Eeuo pipefail
umask 077

usage() {
  cat <<'TEXT'
Use: osedocsign COMMAND

  install                 set up the service, or go on with an installation that stopped
  status                  version, whether it can be reached, certificate, failed jobs, space, last backup
  product NAME            make the key for a product that will show the signing screens
  products                list the products and their keys
  new-key NAME            another key for the same product (--replace ends its earlier keys, --scopes A,B changes what it may do)
  revoke KEY_ID           end a key
  company NAME EMAIL PERSON   when people sign in here (SIGN_IN=email): a company with its first manager
  person list             who can sign in here (--company NAME when there are several)
  person add EMAIL NAME sender|manager, person remove EMAIL, person new-device EMAIL
  end-sign-ins            sign everybody out at once, for example when somebody may have a cookie of another person
  allow ADDRESS           let a website show the signing screens, for example https://app.example.com
  check-mail [EMAIL]      sign in to the mail server, and send a test email to this address
  apply                   check settings/service.env after you changed it, and use it
  new-passwords           give the database new passwords, when somebody may have seen the ones from before
  backup                  make a backup now (one is made every day by itself)
  export [FILE]           make a backup with a password, for another computer (--plain without a password)
  check-backup FILE       restore a backup into a throwaway database and check every document in it
  restore FILE            bring a backup back, on an empty server or on this one
  send-waiting            after a restore: let the waiting emails and webhooks go
  use-old [NAME]          go back to a database that a restore put aside
  delete-old [NAME]       delete a database that a restore put aside
  upgrade VERSION         for example: upgrade 1.2.3
  operator COMMAND        retry-failed, end-failed, reissue-links, delete-request, delete-document, delete-batch, delete-template,
                          account, close-account, reopen-account, erase-account or closed-accounts
  start, stop, logs

Options: --folder FOLDER, --answers FILE (install without questions), --confirm TEXT (what you would type), --password-file FILE,
  for install and for restore on an empty server: --name NAME, --way https|behind, --port PORT, --local (a certificate for tests only),
  for upgrade: --from FOLDER (a version that you downloaded yourself)
TEXT
}

# Messages name the command as ": osedocsign ...". Each reader gets it as they have to type it.
say() {
  local text=$* me=${folder:-}/osedocsign
  if [ -z "${folder:-}" ] || [ "$(readlink -f /usr/local/bin/osedocsign 2>/dev/null)" = "$me" ]; then me=osedocsign; fi
  me=": $sudo$me "
  printf '%s\n' "${text//: osedocsign /$me}"
}
warn() { say "$@" >&2; }
die() { warn "$*"; exit 1; }

sudo=''
if [ "$(id -u)" = 0 ] && [ -n "${SUDO_USER:-}" ]; then sudo='sudo '; fi

# --- where things are -------------------------------------------------------------------------------------------------

script=$(readlink -f "${BASH_SOURCE[0]}")
source=$(dirname "$(dirname "$script")")
version_of() { sed -n 's/^  "version": "\([0-9][0-9.]*\)",$/\1/p' "$1/package.json"; }
version=$(version_of "$source")
[ -n "$version" ] || die 'This script must stay in the folder of the service that it came with.'

folder='' answers_file='' confirmation='' password_file='' from='' way='' port='' project='' certificates='' plain=''
args=()
while (($#)); do
  case $1 in
    --folder | --answers | --confirm | --password-file | --from | --way | --port | --name)
      (($# > 1)) || die "$1 needs a value."
      case $1 in
        --folder) folder=$2 ;; --answers) answers_file=$2 ;; --confirm) confirmation=$2 ;; --password-file) password_file=$2 ;;
        --from) from=$2 ;; --way) way=$2 ;; --port) port=$2 ;; --name) project=$2 ;;
      esac
      shift 2 ;;
    --local) certificates=local; shift ;;
    --plain) plain=yes; shift ;;
    *) args+=("$1"); shift ;;
  esac
done
command=${args[0]:-help}
args=("${args[@]:1}")

if [ -z "$folder" ]; then
  # The copy of an installed version knows its installation. A downloaded one uses the usual place.
  if [[ $source == */versions/* ]]; then folder=${source%/versions/*}
  elif [ "$(id -u)" = 0 ]; then folder=/opt/osedocsign
  else folder=$HOME/osedocsign; fi
fi
folder=$(readlink -m "$folder")
[[ $folder =~ ^/[A-Za-z0-9._/-]+$ && $folder != / ]] || die 'The folder can only have letters, numbers and . _ - / in its name.'
settings=$folder/settings

# Nothing from the shell of the person who runs this may change which containers are used, or let waiting emails go.
for name in $(compgen -e); do case $name in COMPOSE_* | OSEDOCSIGN_*) unset "$name" ;; esac; done

temporary=()
files=()
containers=()
network=''
half_restored=''
# shellcheck disable=SC2329 # Called by the trap below.
clean_up() {
  local status=$?
  trap - EXIT
  if [ -n "$half_restored" ]; then
    use_settings "$settings"
    tools delete-database osedocsign_incoming >/dev/null 2>&1 || true
    tools prepare-database >/dev/null 2>&1 || true
  fi
  if ((${#containers[@]})); then docker rm --force --volumes "${containers[@]}" >/dev/null 2>&1 || true; fi
  if [ -n "$network" ]; then docker network rm "$network" >/dev/null 2>&1 || true; fi
  remove_temporary
  exit "$status"
}
# Only what this run made itself: folders with exactly these names, and single files. Nothing else is ever deleted with what is in it.
remove_temporary() {
  local each
  for each in "${temporary[@]}"; do
    case $each in
      "$folder/settings.next") if ! swap_cut_off; then rm -rf -- "$each"; fi ;;
      "$folder/settings.new" | "$folder/settings.try" | /*/work.??????) rm -rf -- "$each" ;;
    esac
  done
  for each in "${files[@]}"; do if [ -f "$each" ] && [ ! -L "$each" ]; then rm -f -- "$each"; fi; done
  temporary=()
  files=()
}
trap clean_up EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP

# --- what must be there -----------------------------------------------------------------------------------------------

lowest_compose=2.30.0
at_least() { [ "$(printf '%s\n%s\n' "$1" "$2" | sort -V | sed -n 1p)" = "$2" ]; }

check_tools() {
  local tool found
  for tool in docker curl tar flock sha256sum; do command -v "$tool" >/dev/null || die "This needs the program $tool. Please install it first."; done
  docker info >/dev/null 2>&1 || die 'Docker does not answer. Start it, or run this command with sudo.'
  found=$(docker compose version --short 2>/dev/null) || die "This needs Docker Compose $lowest_compose or newer: https://docs.docker.com/engine/install/"
  found=${found#v}
  at_least "${found%%[-+]*}" "$lowest_compose" || die "This needs Docker Compose $lowest_compose or newer, and here is $found: https://docs.docker.com/engine/install/"
}

megabytes() { echo $((($1 + 1048575) / 1048576)); }
free_bytes() { df -PB1 "$1" | awk 'NR==2 {print $4}'; }
need_space() {
  local free
  free=$(free_bytes "$1")
  ((free >= $2)) || die "Not enough space in $1: $(megabytes "$free") MB are free and $(megabytes "$2") MB are needed. Nothing was changed."
}

lock() {
  # The next script of an upgrade inherits the lock through this open file.
  if ! { true >&8; } 2>/dev/null; then
    exec 8>"$folder/.lock"
    flock -n 8 || die 'Another command is working on this installation. Wait until it has ended.'
    rm -rf "$folder"/work.* "$folder/settings.new" "$folder/settings.try"
    remove_cut_off_exports
  fi
}

# The work files of an export that was killed. They have no password, and only an export makes files with these names.
remove_cut_off_exports() {
  local file found=''
  for file in "$folder"/backups/export-*.backup "$folder"/exports/*.part.??????; do
    [[ $file =~ /(export-[0-9]{8}t[0-9]{6}z\.backup|[^/]*\.part\.[A-Za-z0-9]{6})$ ]] && [ -f "$file" ] || continue
    rm -f -- "$file"
    found=yes
  done
  if [ -n "$found" ]; then warn 'An export was cut off. Its unfinished files had no password and were removed.'; fi
}

confirm() {
  local typed=$confirmation
  if [ -z "$typed" ]; then
    [ -t 0 ] || die "This needs --confirm \"$1\""
    read -r -p "Type \"$1\" to go on: " typed
  fi
  [ "$typed" = "$1" ] || die 'Stopped. Nothing was changed.'
}

work_folder() {
  local place=$folder
  [ -d "$folder" ] && [ -w "$folder" ] || place=${TMPDIR:-/tmp}
  work=$(mktemp -d "$place/work.XXXXXX")
  temporary+=("$work")
}

# --- containers -------------------------------------------------------------------------------------------------------

image=''
# A number that nobody has on the server: see the Dockerfile.
number=61071:61071
use_version() { image=$1:$version; }

# Reads only names that it knows, and only plain values, because these become part of commands.
read_server() {
  local key value
  while IFS='=' read -r key value; do
    case $key in
      OSEDOCSIGN_PROJECT | OSEDOCSIGN_WAY | OSEDOCSIGN_HOST | OSEDOCSIGN_ADDRESS | OSEDOCSIGN_PORT | OSEDOCSIGN_CERTIFICATES | OSEDOCSIGN_OUTGOING)
        [[ $value =~ ^[][A-Za-z0-9:/._-]+$ ]] || die "The value of $key in $1 is wrong."
        export "$key=$value" ;;
    esac
  done <"$1"
  [[ ${OSEDOCSIGN_PROJECT:-} =~ ^[a-z0-9][a-z0-9-]*$ && ${OSEDOCSIGN_WAY:-} =~ ^(https|behind)$ && ${OSEDOCSIGN_OUTGOING:-} =~ ^(send|hold)$ ]] ||
    die "The file $1 is not complete."
}

# What only Caddy and the service know. It is made again when it is lost, so no backup has it. With a Caddyfile of the operator, which
# does not send it, it stays empty, and the service believes the header as it does without a secret.
make_proxy_secret() {
  local file=$folder/proxy.env secret
  if grep -qs Caddyfile "$folder/compose.override.yaml"; then
    [ "$(cat "$file" 2>/dev/null)" = PROXY_SECRET= ] || echo 'PROXY_SECRET=' >"$file"
  elif ! grep -qsxE 'PROXY_SECRET=[0-9a-f]{64}' "$file"; then
    secret=$(head -c 32 /dev/urandom | od -An -vtx1 | tr -d ' \n') && [ ${#secret} = 64 ] || die 'No secret could be made.'
    echo "PROXY_SECRET=$secret" >"$file"
  fi
}

# The settings that the containers get. Everything that Compose puts into its files is set here, every time.
use_settings() {
  read_server "$1/server.env"
  use_version "$OSEDOCSIGN_PROJECT"
  if [ "$OSEDOCSIGN_WAY" = https ]; then make_proxy_secret; fi
  OSEDOCSIGN_CADDY_CERTIFICATES='grace_period 20s'
  if [ "$OSEDOCSIGN_CERTIFICATES" = local ]; then OSEDOCSIGN_CADDY_CERTIFICATES=local_certs; fi
  export OSEDOCSIGN_CADDY_CERTIFICATES OSEDOCSIGN_SETTINGS=$1 OSEDOCSIGN_FOLDER=$folder OSEDOCSIGN_SOURCE=$source OSEDOCSIGN_IMAGE=$image
  export OSEDOCSIGN_DATA_VERSION=${data_version:-$version}
  # Files that a container sees one by one. It keeps the old one when a new one takes its place, so another value here makes it again.
  OSEDOCSIGN_SETTINGS_STATE=$(stat -c %i-%Y "$1/accepted.env" "$1/server.env" "$source/server/backup.sh" "$source/server/Caddyfile" | tr '\n' -)
  export OSEDOCSIGN_SETTINGS_STATE
  compose_files=(-f "$source/server/compose.yaml" -f "$source/server/compose.$OSEDOCSIGN_WAY.yaml")
  if [ -f "$folder/compose.override.yaml" ]; then compose_files+=(-f "$folder/compose.override.yaml"); fi
}

compose() { docker compose --progress quiet --project-name "$OSEDOCSIGN_PROJECT" --project-directory "$folder" --env-file /dev/null "${compose_files[@]}" "$@"; }
# A command of the service with its settings. The second form passes the input on.
tools() { compose run --rm -T --no-deps tools "$@" </dev/null; }
# A command that needs no settings, no database and no network.
plain_tool() { docker run --rm -i --ulimit core=0 --user "$number" --network none --log-driver none --entrypoint node "$image" dist/cli/index.js "$@"; }

build_image() {
  say "Building version $version. This takes some minutes the first time."
  local log=$folder/build.log
  [ -d "$folder" ] || log=/dev/null
  if ! docker build --tag "$image" "$source" >"$log" 2>&1; then
    if [ -f "$log" ]; then tail -n 15 "$log" >&2; fi
    die "The image could not be built. Nothing that runs was changed. All of the output is in $log"
  fi
}

have_image() { docker image inspect "$image" >/dev/null 2>&1; }

copy_source() { # FROM TO
  local part=$folder/versions/.part
  [[ $2 =~ ^"$folder"/versions/[0-9]+\.[0-9]+\.[0-9]+$ ]] || die 'This is not the folder of a version. Nothing was changed.'
  mkdir -p "$folder/versions"
  rm -rf "$part"
  mkdir "$part"
  # The source is not secret, and the containers must be able to read it.
  (umask 022 && tar -C "$1" --exclude=./node_modules --exclude=./.git --exclude=./dist --mode=u+rwX,go+rX -cf - . | tar -C "$part" -xf -)
  chmod 755 "$part"
  rm -rf "$2"
  mv "$part" "$2"
}

set_current() {
  ln -sfn "versions/$version" "$folder/.current"
  mv -T "$folder/.current" "$folder/current"
  # A file and not a link, so that it also works when somebody links to it from /usr/local/bin.
  cat >"$folder/.osedocsign" <<'SCRIPT'
#!/bin/sh
exec bash "$(dirname "$(readlink -f "$0")")/current/server/osedocsign.sh" "$@"
SCRIPT
  chmod 755 "$folder/.osedocsign"
  mv "$folder/.osedocsign" "$folder/osedocsign"
  # Short to type, for the installation in the usual place and only when nothing else has the name.
  if [ "$folder" = /opt/osedocsign ] && [ "$(id -u)" = 0 ] && [ ! -e /usr/local/bin/osedocsign ]; then
    ln -s "$folder/osedocsign" /usr/local/bin/osedocsign 2>/dev/null || true
  fi
}

wait_app() {
  local end=$((SECONDS + 120))
  until compose exec -T app node -e 'fetch("http://127.0.0.1:3000/readyz").then(a=>process.exit(a.ok?0:1),()=>process.exit(1))' </dev/null >/dev/null 2>&1; do
    if ((SECONDS >= end)); then
      compose logs --no-log-prefix --tail 15 app >&2 || true
      return 1
    fi
    sleep 1
  done
}

# compose.override.yaml can give files of the operator to the service, which reads them with its own number. Files inside the folder of the
# installation get its group here. Their owner stays, so that a version before 0.12.0, which had another number, can still read them on
# the way back. Nobody else comes into this folder, so a key stays private there.
own_files() {
  local config file user group mode missing='' inside
  inside=$(readlink -f "$folder")
  # The output has the settings of the service, so it goes nowhere else.
  config=$(compose config app tools 2>/dev/null) || return 0
  # Somebody who chose another number looks after the files too.
  [ "$(grep -c "^ *user: [\"']\{0,1\}$number" <<<"$config")" = 2 ] || return 0
  while IFS= read -r file; do
    [ -f "$file" ] || continue
    read -r user group mode < <(stat -L -c '%u %g %a' -- "$file")
    mode=$((8#$mode))
    if [[ $(readlink -f -- "$file") != "$inside"/* ]] && ((mode & 4)) && head -c 100000 -- "$file" | grep -a -c 'PRIVATE KEY-----' >/dev/null; then
      warn "EVERYBODY ON THIS SERVER CAN READ THE PRIVATE KEY $file. Correct it: ${sudo}chown ${number%:*} $file && ${sudo}chmod 600 $file"
    fi
    if ((mode & 4)) || { [ "$user" = "${number%:*}" ] && ((mode & 256)); } || { [ "$group" = "${number#*:}" ] && ((mode & 32)); }; then continue; fi
    if [[ $(readlink -f -- "$file") == "$inside"/* ]] && chgrp "${number#*:}" -- "$file" 2>/dev/null && chmod g+r -- "$file"; then
      say "The service may read $file now: it got the group ${number#*:}."
      continue
    fi
    missing=yes
    warn "The service has the user number ${number%:*} since version 0.12.0 and cannot read $file, which compose.override.yaml gives it.
If it is a private key:  ${sudo}chown ${number%:*} $file && ${sudo}chmod 600 $file
If it is a certificate:  ${sudo}chmod 644 $file"
  done < <(sed -n -E "s/^ *source: [\"']?(\/[^\"']*)[\"']?$/\1/p" <<<"$config" | sort -u)
  [ -z "$missing" ]
}

start_database() { compose up -d --wait --wait-timeout 300 db || die 'The database did not start. See: osedocsign logs db'; }

start_service() {
  local front=app port=3000 problem
  if [ "$OSEDOCSIGN_WAY" = https ]; then front=caddy port=443; fi
  own_files || warn 'The service starts without these files. After the correction run: osedocsign start'
  # Everything, with the services that compose.override.yaml adds.
  if ! compose up --detach || [[ ! $(compose port "$front" "$port" 2>/dev/null) =~ :[1-9] ]]; then
    # When the port was taken, Docker keeps a container that the next start would run without any port.
    compose rm --force --stop "$front" >/dev/null 2>&1 || true
    return 1
  fi
  wait_app || return 1
  if [ "$OSEDOCSIGN_WAY" = https ]; then
    # Caddy needs a moment. Anything else that is wrong there is for "status", because this can also run before there is a certificate.
    for _ in 1 2 3 4 5; do
      if problem=$(reach 2>&1); then break; fi
      if [[ $problem == *'DOES NOT KNOW ITS CADDY'* ]]; then warn "$problem"; break; fi
      sleep 1
    done
  fi
}

# Everything but the database. A container that shares the network of the app, such as an adapter, has to start again with it.
stop_service() {
  local name there others=()
  there=$(compose ps --all --services) || die 'Docker did not say what runs. Nothing was changed by this step: run the command again.'
  while read -r name; do case $name in '' | db | app | backup) ;; *) others+=("$name") ;; esac; done <<<"$there"
  compose stop app backup "${others[@]}" || die 'The service could not be stopped. Run the command again.'
}

# --- reaching it from outside -----------------------------------------------------------------------------------------

# Where Docker listens for people, as curl wants it. compose.override.yaml can have given it one address or another port.
front_address() { # SERVICE PORT
  local found place
  found=$(compose port "$1" "$2" 2>/dev/null) && [[ $found =~ :[1-9][0-9]*$ ]] || { echo "Docker has no open port for $1"; return 1; }
  place=${found%:*}
  case $place in
    0.0.0.0 | '[::]' | ::) place=127.0.0.1 ;;
    '['*) ;;
    *:*) place="[$place]" ;;
  esac
  front=$place:${found##*:}
}

# Asks whether the service is ready. When it does not know its Caddy, it answers 421 to what comes through there.
ask_ready() {
  local code
  if code=$(curl "${options[@]}" --write-out '%{http_code}' "$@"); then return 0; fi
  if [ "$code" = 421 ]; then
    echo 'THE SERVICE DOES NOT KNOW ITS CADDY. Every signature is recorded with the address of Caddy, and all visitors together share the limits of one.
Run: osedocsign start
If that does not help, compose.override.yaml gives Caddy another configuration: see "Whom you trust" in docs/operators.md.'
  fi
  return 1
}

reach() {
  local front options=(--silent --show-error --fail --noproxy '*' --max-time 10 --output /dev/null)
  if [ "$OSEDOCSIGN_WAY" = https ]; then
    if [ "$OSEDOCSIGN_CERTIFICATES" = local ]; then
      compose exec -T caddy cat /data/caddy/pki/authorities/local/root.crt </dev/null >"$folder/local-authority.crt" 2>/dev/null || return 1
      options+=(--cacert "$folder/local-authority.crt")
    fi
    front_address caddy 443 || return 1
    ask_ready --connect-to "$OSEDOCSIGN_HOST:443:$front" "$OSEDOCSIGN_ADDRESS/readyz"
  else
    front_address app 3000 || return 1
    ask_ready "http://$front/readyz"
  fi
}

wait_reach() {
  local end=$((SECONDS + 180)) problem
  until problem=$(reach 2>&1); do
    if ((SECONDS >= end)); then warn "$problem"; return 1; fi
    sleep 2
  done
}

dns_note() {
  local found
  found=$(getent ahosts "$OSEDOCSIGN_HOST" 2>/dev/null | awk '{print $1}' | sort -u | tr '\n' ' ') || true
  if [ -z "$found" ]; then warn "The name $OSEDOCSIGN_HOST leads nowhere yet. Make a DNS record of the type A with the public address of this server."
  else say "The name $OSEDOCSIGN_HOST leads to: $found- check that this is the public address of this server."; fi
}

proxy_note() {
  cat <<TEXT

The service waits on http://127.0.0.1:$OSEDOCSIGN_PORT for your own web server. Add one of these to it.

nginx, inside the server block that has the certificate of $OSEDOCSIGN_HOST:

    client_max_body_size 21m;
    location / {
        proxy_pass http://127.0.0.1:$OSEDOCSIGN_PORT;
        proxy_http_version 1.1;
        proxy_request_buffering off;
        proxy_read_timeout 120s;
        proxy_set_header Host \$host;
        proxy_set_header X-Forwarded-For \$remote_addr;
        proxy_set_header X-Forwarded-Proto https;
    }

Caddy:

    $OSEDOCSIGN_HOST {
        reverse_proxy 127.0.0.1:$OSEDOCSIGN_PORT
    }

The header X-Forwarded-For must be set exactly like this: the service records it as the address of the person who signs.
TEXT
}

# --- settings ---------------------------------------------------------------------------------------------------------

split_settings() { # Reads "file KEY=value" lines and writes them into FOLDER/file.env
  local to=$1 line file complete=''
  # Called in conditions, where bash does not stop by itself: every step says what happens when it fails.
  rm -rf "$to" && mkdir "$to" || return 1
  while IFS= read -r line; do
    file=${line%% *}
    case $file in
      service | admin | owner | server) printf '%s\n' "${line#* }" >>"$to/$file.env" || return 1 ;;
      complete) complete=yes ;;
      *) return 1 ;;
    esac
  done
  [ "$complete" = yes ] || return 1
  for file in service admin owner server; do [ -s "$to/$file.env" ] || return 1; done
  # What is in use. service.env is the one that people change, and "apply" brings the two together.
  cp "$to/service.env" "$to/accepted.env" || return 1
  sync "$to"/*
}

declare -A answer=()
ask() { # KEY QUESTION [DEFAULT] [hidden]
  local key=$1 question=$2 typed='' old=${answer[$1]:-${3:-}}
  if [ "${4:-}" = hidden ]; then
    IFS= read -r -s -p "$question: " typed
    echo
  else read -r -p "$question${old:+ [$old]}: " typed; fi
  answer[$key]=${typed:-$old}
}

ask_mail() {
  say 'The service sends emails through an account at your mail provider.'
  ask SMTP_HOST 'Name of the mail server, for example smtp.example.com'
  ask SMTP_PORT 'Its port (587 or 465)' 587
  ask SMTP_USER 'User name for it'
  ask SMTP_PASSWORD 'Password for it (you will not see it)' '' hidden
  ask SMTP_FROM 'Address that the emails come from' "${answer[SMTP_USER]}"
}

ask_all() {
  local key
  ask ADDRESS 'Web address of the service, for example https://signing.example.com'
  if [ -z "$way" ]; then
    say 'How do people reach it?'
    say '  https   this service gets its own certificate and uses ports 80 and 443 (an empty server)'
    say '  behind  there is a web server on this computer already, which passes the address on'
    ask WAY 'Which way' https
  fi
  if [ "${answer[WAY]:-$way}" = behind ] && [ -z "$port" ]; then ask LOCAL_PORT 'Free port on this computer for your web server to use' 3000; fi
  ask_mail
  say 'People can sign in here with their email address and use the screens of this service. Other software can show the screens too. Both is possible.'
  ask PEOPLE 'Do people sign in here, yes or no (can be changed later)' no
  case ${answer[PEOPLE]} in
    [Yy] | [Yy]es | YES)
      answer[SIGN_IN]=email
      ask COMPANY 'Name of your company or organisation, as people will see it'
      ask MANAGER_NAME 'Name of the first person, who can add the others'
      ask MANAGER_EMAIL 'Email address of this person' ;;
    *) for key in SIGN_IN COMPANY MANAGER_NAME MANAGER_EMAIL; do answer[$key]=''; done ;;
  esac
  ask OFFICE_FRAME_ORIGINS 'Address of your software that will show the signing screens (can be added later)'
  ask PRODUCT 'Name of that software, to make its key (empty: later)'
}

answers() { # One KEY=value on each line, for the service's own check. They go through a pipe and never onto a command line.
  local key
  if [ -n "$answers_file" ]; then grep -v -E '^TEST_EMAIL=' -- "$answers_file" || true
  else for key in "${!answer[@]}"; do case $key in TEST_EMAIL | PEOPLE) ;; *) printf '%s=%s\n' "$key" "${answer[$key]}" ;; esac; done; fi
  printf '\nPROJECT=%s\n' "$project"
  if [ -n "$way" ]; then printf 'WAY=%s\n' "$way"; fi
  if [ -n "$port" ]; then printf 'LOCAL_PORT=%s\n' "$port"; fi
  if [ -n "$certificates" ]; then printf 'CERTIFICATES=%s\n' "$certificates"; fi
}
extra_answer() { if [ -n "$answers_file" ]; then sed -n "s/^$1=//p" -- "$answers_file"; else printf '%s' "${answer[$1]:-}"; fi; }

# Lets Docker open the ports for a moment, exactly as it will do later. Another program can have them on any address.
check_ports() {
  local taken problem ports=(80 443)
  if [ "$OSEDOCSIGN_WAY" = behind ]; then ports=("$OSEDOCSIGN_PORT")
  # Whoever changes the ports knows better which ones are free.
  elif grep -q -E '^[^#]*ports:' "$folder/compose.override.yaml" 2>/dev/null; then return; fi
  for taken in "${ports[@]}"; do
    local name=osedocsign-port-$$-$taken address=
    if [ "$OSEDOCSIGN_WAY" = behind ]; then address=127.0.0.1:; fi
    containers+=("$name")
    if problem=$(docker run --rm --name "$name" --log-driver none --entrypoint true --publish "$address$taken:$taken" "$image" 2>&1 </dev/null); then continue; fi
    grep -q -E 'already (in use|allocated)|ports are not available' <<<"$problem" || die "Docker cannot use port $taken: $problem"
    if [ "$OSEDOCSIGN_WAY" = https ]; then die "Another program uses port $taken. If that is a web server that should stay, install with --way behind."; fi
    die "Another program uses port $taken. Choose a free one with --port."
  done
}

# Old documents without their keys would be lost for good if new keys were made over them.
refuse_leftovers() {
  local volumes there
  local unknown='Docker did not say which databases and containers there are. Nothing was changed.'
  [[ $project =~ ^[a-z0-9][a-z0-9-]{0,39}$ ]] || die 'The name can have up to 40 small letters, numbers and -.'
  volumes=$(docker volume ls --quiet --filter "label=com.docker.compose.project=$project") || die "$unknown"
  if [ -z "$volumes" ]; then
    volumes=$(docker volume ls --quiet) || die "$unknown"
    volumes=$(grep -x "${project}_database" <<<"$volumes") || volumes=''
  fi
  if [ -n "$volumes" ]; then
    die "There is a database of an installation with the name $project, and its settings are not in $settings. Nothing was changed.
Use the folder that belongs to it, or bring a backup back under another name: osedocsign.sh restore FILE --name OTHER-NAME --folder OTHER-FOLDER"
  fi
  there=$(docker ps --all --quiet --filter "label=com.docker.compose.project=$project") || die "$unknown"
  if [ -n "$there" ]; then die "Docker has containers of something else with the name $project. Choose another one with --name."; fi
}

prepare_folder() {
  if [ -d "$folder" ] && [ ! -d "$folder/versions" ] && [ -n "$(find "$folder" -mindepth 1 -maxdepth 1 ! -name compose.override.yaml)" ]; then die "The folder $folder has other files in it. Choose an empty one with --folder."; fi
  mkdir -p "$folder/backups" || die "The folder $folder cannot be made. Use sudo, or choose another one with --folder."
  chmod 700 "$folder" "$folder/backups"
  lock
  need_space "$folder" $((3 * 1024 * 1048576))
}

use_source() {
  if [ "$source" != "$folder/versions/$version" ]; then
    copy_source "$source" "$folder/versions/$version"
    source=$folder/versions/$version
  fi
}

swap_cut_off() { grep -q '^swapping ' "$folder/restoring" 2>/dev/null; }
installed() { [ -d "$settings" ] || swap_cut_off; }
open_installation() {
  installed || die "There is no installation in $folder. Use --folder, or start with: install"
  check_tools
  lock
  if swap_cut_off; then
    say 'The last restore was cut off at its end. Finishing it.'
    finish_swap
    start_service || die 'The service did not start. See: osedocsign logs app'
    say "Restored: the service runs with the state of $(cat "$folder/.restored" 2>/dev/null || echo 'the database that was chosen')."
  fi
  use_settings "$settings"
}

check_mail() {
  local problem to=''
  say 'Signing in to the mail server.'
  while ! problem=$(tools check-mail 2>&1); do
    warn "$problem"
    if [ -n "$answers_file" ] || [ ! -t 0 ]; then die 'The installation stopped before anything was started. Correct the answers and run it again.'; fi
    read -r -p 'Enter the mail settings again (a), or go on without a working mail server (g)? ' to
    if [ "$to" = g ]; then return; fi
    ask_mail
    make_settings || die 'Run the installation again.'
  done
  to=$(extra_answer TEST_EMAIL)
  if [ -z "$answers_file" ] && [ -t 0 ]; then read -r -p 'Send a test email to this address (empty: no): ' to; fi
  if [ -n "$to" ]; then tools check-mail "$to" || die 'The test email could not be sent.'; say "A test email is on its way to $to."; fi
}

make_settings() {
  temporary+=("$folder/settings.new")
  answers | plain_tool new-settings | split_settings "$folder/settings.new" && use_settings "$folder/settings.new"
}

# --- work that was cut off --------------------------------------------------------------------------------------------

# A question that failed is never a "no". The list ends with a line that says so, and without it nothing goes on.
database_list=''
read_databases() {
  database_list=$(tools list-databases) || database_list=''
  [ "${database_list##*$'\n'}" = complete ] || die 'The database did not say what is in it. Nothing was changed by this step: run the command again.'
}
listed() { grep -q "^$1 [0-9]" <<<"$database_list"; }
# Into $found_version: a number, or "none" for a database without anything in it.
read_version() {
  found_version=$(tools database-version) || found_version=''
  [[ $found_version =~ ^([0-9]+|none)$ ]] || die 'The database did not say its version. Nothing was changed by this step: run the command again.'
}

# A restore writes down what it is about to do. Whatever happened in between, this ends it, and can itself be repeated.
finish_swap() {
  local word name aside kind kept here=$settings time='[0-9]{8}t[0-9]{6}z'
  read -r word name aside kind <"$folder/restoring" || true
  [[ "$word $name $aside $kind" =~ ^swapping\ osedocsign_(incoming|before_$time)\ osedocsign_before_$time\ (new|replaces)$ ]] || die "The file $folder/restoring is not complete. Nothing was changed."
  kept=$folder/settings-${aside#osedocsign_}
  [ -d "$here" ] || here=$folder/settings.next
  use_settings "$here"
  start_database
  stop_service
  read_databases
  if listed "$name"; then
    tools swap-database "$name" "$aside" >/dev/null || die 'The databases did not change places yet. Nothing is lost: run the command again.'
    read_databases
  fi
  # Only after it was seen that both are where they belong.
  if ! listed osedocsign || listed "$name" || { [ "$kind" = replaces ] && ! listed "$aside"; }; then die 'The databases are not where they belong. Nothing was deleted: run the command again.'; fi
  if [ -d "$folder/settings.next" ]; then
    if [ -d "$settings" ]; then mv -T "$settings" "$kept"; fi
    mv -T "$folder/settings.next" "$settings"
  fi
  use_settings "$settings"
  if [ "$name" != osedocsign_incoming ]; then rm -rf "$folder/settings-${name#osedocsign_}"; fi
  # On an empty server there was at most a database without anything in it. The command looks itself, and deletes no other.
  if [ "$kind" = new ]; then
    if ! listed "$aside" || tools delete-database "$aside" --empty; then rm -rf "$kept"
    else warn "There was a database already. It is kept as $aside, and its settings are in $kept."; fi
  fi
  rm -f "$folder/upgrading"
  rm "$folder/restoring"
  use_settings "$settings"
}

guard() {
  if [ -f "$folder/restoring" ]; then die 'The restore on this server did not finish. Run it again: osedocsign restore FILE'; fi
  if [ -f "$folder/upgrading" ]; then die "An upgrade was cut off. Finish it first: osedocsign upgrade $(cut -d' ' -f2 "$folder/upgrading")"; fi
}

set_outgoing() {
  sed "s/^OSEDOCSIGN_OUTGOING=.*/OSEDOCSIGN_OUTGOING=$1/" "$settings/server.env" >"$settings/server.env.new"
  mv "$settings/server.env.new" "$settings/server.env"
  use_settings "$settings"
}

# Backups, containers and restores use accepted.env, so a mistake in service.env stays without any effect until "apply" has looked at it.
unapplied() { ! cmp -s "$settings/service.env" "$settings/accepted.env"; }
changes_note() {
  local problem
  unapplied || return 0
  if problem=$(compare_settings 2>&1); then warn 'settings/service.env HAS CHANGES THAT ARE NOT IN USE and not in the backups. To use them: osedocsign apply'
  else warn "settings/service.env HAS CHANGES THAT ARE REFUSED. They are not in use and not in the backups: $problem"; fi
}
compare_settings() { { prefixed service "$settings/service.env"; prefixed before "$settings/accepted.env"; } | plain_tool check-change; }
# The settings of this server, for the command that puts a backup into them.
installed_settings() {
  prefixed service "$settings/accepted.env"
  prefixed admin "$settings/admin.env"
  prefixed server "$settings/server.env"
}

# [FILE]: as Docker reads it. Spaces around and quotes do not count, and the last line wins.
people_sign_in() { [ "$(sed -n "s/^[[:space:]]*SIGN_IN=[[:space:]]*[\"']\{0,1\}\([a-z]*\).*/\1/p" "${1:-$settings/accepted.env}" | tail -n 1)" = email ]; }
held_note() {
  [ "$OSEDOCSIGN_OUTGOING" = hold ] || return 0
  warn 'EMAILS AND WEBHOOKS ARE HELD since the restore. When the old server is off, run: osedocsign send-waiting'
  if people_sign_in; then warn 'Until then nobody can sign in here.'; fi
}

# --- commands ---------------------------------------------------------------------------------------------------------

command_install() {
  check_tools
  if installed && [ -L "$folder/current" ] && [ "$(version_of "$folder/current")" != "$version" ]; then
    die "Version $(version_of "$folder/current") is installed in $folder. To change it: osedocsign upgrade $version --from $source"
  fi
  if [ -n "$answers_file" ]; then answers_file=$(readlink -f "$answers_file"); [ -r "$answers_file" ] || die 'The file with the answers cannot be read.'
  elif [ ! -t 0 ] && ! installed; then die 'Nobody is here to answer the questions. Use --answers FILE, see docs/operators.md.'; fi
  prepare_folder
  use_source
  project=${project:-osedocsign}
  if installed; then
    say "Going on with the installation in $folder. Its settings and keys stay as they are."
    use_settings "$settings"
    guard
    build_image
  else
    refuse_leftovers
    use_version "$project"
    build_image
    while :; do
      if [ -z "$answers_file" ]; then ask_all; fi
      if make_settings; then break; fi
      if [ -n "$answers_file" ]; then die 'Correct the answers and run the installation again. Nothing was started.'; fi
      say 'Please answer again. What you typed before is offered.'
    done
    check_ports
    check_mail
    extra_answer PRODUCT >"$folder/.first-product"
    # Three lines, or nothing.
    if [ -n "$(extra_answer COMPANY)" ]; then for name in COMPANY MANAGER_EMAIL MANAGER_NAME; do printf '%s\n' "$(extra_answer "$name")"; done; fi >"$folder/.first-person"
    # All settings are complete before the first volume exists, and they appear in one step.
    mv -T "$folder/settings.new" "$settings"
    use_settings "$settings"
  fi
  set_current
  say 'Starting the database.'
  start_database
  tools prepare-database
  # Installing again meets a service and a backup that work already. They and the migration could wait for each other.
  stop_service
  tools migrate-database
  say 'Starting the service.'
  start_service || die "The service did not start. After correcting the cause run the installation again: osedocsign install"
  if [ "$OSEDOCSIGN_WAY" = https ]; then
    dns_note
    say 'Waiting for the certificate.'
    wait_reach || die "Everything runs, but $OSEDOCSIGN_ADDRESS cannot be reached yet. Check the DNS record, and that ports 80 and 443 are open from outside.
After that, and as often as you like: osedocsign install
What the certificate part says: osedocsign logs caddy
If you mistyped the address, nobody has a link to it yet: remove the installation as docs/operators.md says, and install again."
  else
    wait_reach || die "Nothing answers on http://127.0.0.1:$OSEDOCSIGN_PORT. See: osedocsign logs app"
    proxy_note
  fi
  first_product
  first_person
  held_note
  say "
The signing service is ready: $OSEDOCSIGN_ADDRESS
Everything is in $folder. What you can do with it: osedocsign help
How to put the screens into your software: https://github.com/edtrackai/OS-EDOCSIGN/blob/v$version/docs/connect.md
A backup is made every day in $folder/backups. It is on this computer only. Make one for another computer with: osedocsign export"
}

# The key is shown once. If it was cut off before that, nobody has seen the key, and a new one takes its place.
first_product() {
  local name state=$folder/.first-product
  [ -s "$state" ] || return 0
  name=$(cat "$state")
  [ -n "$name" ] || return 0
  say
  say "The key for $name:"
  if [ -f "$state.making" ]; then tools new-key "$name" --replace 2>/dev/null || tools product "$name"
  else
    touch "$state.making"
    tools product "$name"
  fi
  rm -f "$state" "$state.making"
}

# The setup code is shown once too, and a new one takes its place in the same way.
first_person() {
  local company email name again=() state=$folder/.first-person
  [ -s "$state" ] || return 0
  { read -r company && read -r email && read -r name; } <"$state" || die "$state is not complete. Delete it and use: osedocsign company"
  say
  say "$name can add the other people of $company. On $OSEDOCSIGN_ADDRESS they get a code by email first, and then type this one:"
  if [ -f "$state.making" ]; then again=(--again); else touch "$state.making"; fi
  tools company "$company" "$email" "$name" "${again[@]}"
  rm -f "$state" "$state.making"
}

command_status() {
  local newest='' problem running
  open_installation
  say "Version $version in $folder"
  if [ -f "$folder/upgrading" ]; then warn "AN UPGRADE WAS CUT OFF. Finish it: osedocsign upgrade $(cut -d' ' -f2 "$folder/upgrading")"; fi
  if [ -f "$folder/restoring" ]; then warn 'A RESTORE WAS CUT OFF. Run it again.'; fi
  if running=$(compose ps --services --status running | sort | tr '\n' ' '); then say "Running: ${running:-nothing. Start it with: osedocsign start}"
  else warn 'Docker did not say what runs.'; fi
  if problem=$(reach 2>&1); then
    say "Reached: $OSEDOCSIGN_ADDRESS answers on this server"
    if [ "$OSEDOCSIGN_WAY" = https ]; then say "Certificate until: $(tools certificate-end "$OSEDOCSIGN_HOST" caddy)"; fi
  else warn "NOT REACHED: $problem"; fi
  if [[ " $running" == *' db '* ]]; then tools status || true; fi
  say "Free space: $(megabytes "$(free_bytes "$folder")") MB for backups"
  # Only whole backups have these names: they get them after they were looked at again.
  newest=$(find "$folder/backups" -maxdepth 1 -name '*.backup' -printf '%T@ %f %s %TY-%Tm-%Td %TH:%TM\n' | sort -rn | sed -n 1p)
  if [ -n "$newest" ]; then
    read -r _ name size day time <<<"$newest"
    say "Last good backup: $name, $(megabytes "$size") MB, $day $time"
  else warn 'THERE IS NO BACKUP YET. Make one with: osedocsign backup'; fi
  if [ -f "$folder/backups/last-problem.txt" ]; then
    warn 'THE LAST DAILY BACKUP DID NOT WORK:'
    sed 's/^/  /' "$folder/backups/last-problem.txt" >&2
  fi
  changes_note
  held_note
}

make_backup() { # KIND, and its name into $made. Nothing that is not the name of a new backup gets out of here.
  made=$(compose run --rm -T --no-deps backup make "$1" </dev/null) || return 1
  [[ $made =~ ^[a-z0-9.-]+-[0-9]{8}t[0-9]{6}z\.backup$ && $made == "$1"-* && -f $folder/backups/$made ]]
}

command_backup() {
  open_installation
  guard
  start_database
  make_backup manual || die 'No backup was made.'
  say "Backup: $folder/backups/$made"
  say 'It was read again and is complete. It is on this computer only, and it holds the keys of the service.'
  say 'Make one for another computer with: osedocsign export'
  changes_note
}

# A password from a file must be the same as the one that somebody types, or the backup cannot be opened in the other way.
read_password() { # Into $password
  local again LC_ALL=C
  if [ -n "$password_file" ]; then
    [ -r "$password_file" ] && [ ! -d "$password_file" ] || die 'The file with the password does not exist, or it cannot be read.'
    # Without a zero byte in it this reads to the end, which is no success for bash.
    if IFS= read -r -d '' password < <(head -c 10000 -- "$password_file"); then password=$'\1'; fi
    password=${password%%$'\n'*}
    password=${password%$'\r'}
    case $password in
      *[[:cntrl:]]* | $'\xef\xbb\xbf'* | $'\xff\xfe'* | $'\xfe\xff'*)
        die 'The first line of this file is not a plain password: it has signs in it that nobody can see or type, for example a tab. Save it as plain text (UTF-8 without BOM).' ;;
    esac
    return
  fi
  [ -t 0 ] || die 'This needs --password-file FILE.'
  IFS= read -r -s -p 'Password of the backup: ' password; echo
  case $password in *[[:cntrl:]]*) die 'The password has a sign in it that nobody can see, for example a tab.' ;; esac
  if [ "${1:-}" = twice ]; then
    IFS= read -r -s -p 'The same again: ' again; echo
    [ "$password" = "$again" ] || die 'The two passwords are different.'
  fi
}
# printf is part of bash, so the password is in no process list.
with_password() { { printf '%s\n' "$password"; cat; } | plain_tool "$1"; }

command_export() {
  local target=${args[0]:-} file part sum
  password=''
  if [ -n "$target" ]; then
    target=$(readlink -f "$target") || die 'The folder for this file does not exist.'
    [ ! -e "$target" ] || die "$target exists already."
  fi
  open_installation
  guard
  if [ -z "$plain" ]; then
    read_password twice
    ((${#password} >= 12)) || die 'The password must have at least 12 characters.'
  fi
  start_database
  make_backup export || die 'No backup was made.'
  file=$folder/backups/$made
  files+=("$file")
  if [ -z "$target" ]; then
    mkdir -p "$folder/exports"
    target=$folder/exports/$OSEDOCSIGN_HOST-${made#export-}
    if [ -z "$plain" ]; then target+=.encrypted; fi
  fi
  part=$(mktemp "$target.part.XXXXXX")
  files+=("$part")
  need_space "$(dirname "$target")" "$(stat -c %s "$file")"
  if [ -n "$plain" ]; then cp "$file" "$part"
  else
    with_password encrypt-backup <"$file" >"$part" || die 'The file could not be written.'
    sum=$(with_password decrypt-backup <"$part" | sha256sum) || die 'The new file could not be read again.'
    [ "$sum" = "$(sha256sum <"$file")" ] || die 'The new file is not the same as the backup.'
  fi
  sync "$part"
  # A file that somebody asked for in a place of their own is theirs to copy.
  if [ -n "${args[0]:-}" ] && [ -n "$sudo" ]; then chown "$SUDO_UID:$SUDO_GID" "$part"; fi
  mv -n "$part" "$target"
  [ ! -e "$part" ] || die "$target exists already."
  say "Backup for another computer: $target"
  if [ -n "$plain" ]; then warn 'It holds the keys of the service and all documents, without a password. Whoever has this file has everything.'
  else say 'Copy it to another computer and keep the password somewhere else. Without the password nobody can open it.'; fi
  changes_note
}

# Checks a backup and takes it apart in $work. Nothing is used before all of it was proven.
open_backup() {
  local file=$1 tar=$1 size supported members='manifest.json service.env server.env database.dump SHA256SUMS'
  [ -f "$file" ] && [ -r "$file" ] || die 'This file does not exist, or it cannot be read.'
  size=$(stat -c %s "$file")
  need_space "$(dirname "$work")" $((2 * size + 50 * 1048576))
  if [ "$(head -c 19 "$file" | tr -d '\0')" = OSEDOCSIGN-BACKUP-1 ]; then
    read_password
    with_password decrypt-backup <"$file" >"$work/backup.tar" || die 'Nothing was changed.'
    tar=$work/backup.tar
  fi
  if [ "$(tar -tf "$tar" 2>/dev/null | tr '\n' ' ')" != "$members " ] || grep -q -v '^-' <<<"$(tar -tvf "$tar")"; then
    die 'This is not a backup of this service, or the file is damaged or incomplete. Nothing was changed.'
  fi
  tar -C "$work" --no-same-owner --no-same-permissions -xf "$tar" 2>/dev/null || die 'The file is damaged or incomplete. Nothing was changed.'
  rm -f "$work/backup.tar"
  if [ "$(sed 's/^[0-9a-f]\{64\}  //' "$work/SHA256SUMS" | tr '\n' ' ')" != 'manifest.json service.env server.env database.dump ' ] ||
    ! (cd "$work" && sha256sum --check --status --strict SHA256SUMS); then die 'The file is damaged: its contents are not what was written. Nothing was changed.'; fi
  [[ $(manifest databaseBytes) =~ ^[0-9]{1,15}$ && $(manifest databaseVersion) =~ ^[0-9]{1,6}$ ]] || die 'The file is damaged: it does not say what is in it. Nothing was changed.'
  [ "$(manifest format)" = 1 ] || die 'This backup was made by a newer version. Nothing was changed.'
  supported=$(plain_tool supported-database-version </dev/null) && [[ $supported =~ ^[0-9]+$ ]] || die 'The program of this version does not answer. Nothing was changed.'
  (($(manifest databaseVersion) <= supported)) ||
    die "This backup was made by version $(manifest service), which is newer than this one ($version). Nothing was changed."
  say "Backup of $(manifest madeAt) from version $(manifest service): $(manifest requests) requests, $(manifest finished) of them finished."
}
manifest() { sed -n "s/.*\"$1\" : \"\{0,1\}\([A-Za-z0-9:.-]*\).*/\1/p" "$work/manifest.json"; }

prefixed() { sed "s/^/$1 /" "$2"; }

# PostgreSQL runs the commands in this file, so it does that with the role that owns the tables and not as its administrator.
restore_dump() { # CONTAINER COMMAND... , then the database
  if ! "$@" pg_restore --exit-on-error --username=osedocsign_migrator --dbname="$database" <"$work/database.dump" 2>"$work/problem"; then
    # Some of this text comes out of the backup.
    tail -n 3 "$work/problem" | LC_ALL=C tr -cd '\n -~' >&2
    die 'The database in this backup could not be restored. Nothing that was in use has changed.'
  fi
}
need_database_space() { # COMMAND... that runs something beside the database
  local free need
  free=$("$@" df -PB1 /var/lib/postgresql/data | awk 'NR==2 {print $4}')
  need=$(($(manifest databaseBytes) * 12 / 10 + 200 * 1048576))
  ((free >= need)) || die "Not enough space for the database: $(megabytes "$free") MB are free and $(megabytes "$need") MB are needed. Nothing was changed."
}

# Restores the backup in $work into a database of its own on a network that has no way out, and looks at everything in it. The settings are
# only those of the backup: nothing in the file can reach the administrator of a database that is in use, or anybody outside.
try_out() {
  local db end left label=osedocsign.check=$folder
  prefixed backup "$work/service.env" >"$work/answers"
  prefixed backup-server "$work/server.env" >>"$work/answers"
  plain_tool restored-settings <"$work/answers" | split_settings "$work/settings" || die 'The settings in this backup cannot be used. Nothing was changed.'
  # What a check that was cut off left behind. The lock says that no other one is working for this folder.
  if { true >&8; } 2>/dev/null; then
    left=$(docker ps --all --quiet --filter "label=$label") && if [ -n "$left" ]; then xargs docker rm --force --volumes <<<"$left" >/dev/null; fi
    left=$(docker network ls --quiet --filter "label=$label") && if [ -n "$left" ]; then xargs docker network rm <<<"$left" >/dev/null; fi
  fi
  network=osedocsign-check-$$-$RANDOM
  db=$network-db
  docker network create --internal --label "$label" "$network" >/dev/null
  containers+=("$db")
  docker run -d --rm --ulimit core=0 --name "$db" --network "$network" --network-alias db --label "$label" --log-driver none \
    --volume "$source/server/database.sh:/database.sh:ro,z" --entrypoint bash --env-file "$work/settings/admin.env" postgres:16-trixie /database.sh postgres >/dev/null
  end=$((SECONDS + 120))
  until docker exec "$db" pg_isready -q -h 127.0.0.1 -U postgres 2>/dev/null; do
    ((SECONDS < end)) || die 'The database for the check did not start.'
    sleep 1
  done
  need_database_space docker exec "$db"
  check_tool prepare-database
  database=osedocsign
  restore_dump docker exec -i "$db"
  check_tool migrate-database
  check_tool check-database || die 'THIS BACKUP IS NOT GOOD. Nothing was changed.'
}
check_tool() {
  docker run --rm --ulimit core=0 --user "$number" --network "$network" --log-driver none --env-file "$work/settings/service.env" --env-file "$work/settings/admin.env" \
    --entrypoint node "$image" dist/cli/index.js "$@" </dev/null
}
end_try_out() {
  docker rm --force --volumes "$network-db" >/dev/null
  docker network rm "$network" >/dev/null
  network=''
}

command_check_backup() {
  ((${#args[@]} == 1)) || die 'Say which file: osedocsign check-backup FILE'
  check_tools
  use_version osedocsign-check
  if installed; then
    lock
    read_server "$settings/server.env"
    use_version "$OSEDOCSIGN_PROJECT"
  fi
  have_image || build_image
  work_folder
  open_backup "${args[0]}"
  try_out
  say 'The backup is good. It was restored into a throwaway database, which is gone again. Nobody was written to.'
}

command_restore() {
  local kind=new aside
  ((${#args[@]} == 1)) || die 'Say which file: osedocsign restore FILE'
  local file
  file=$(readlink -f "${args[0]}")
  if installed; then
    open_installation
    use_source
    use_settings "$settings"
    have_image || build_image
  else
    check_tools
    [ -r "$file" ] || die 'This file does not exist, or it cannot be read.'
    prepare_folder
    use_source
    project=${project:-osedocsign}
    use_version "$project"
    refuse_leftovers
    build_image
  fi
  work_folder
  open_backup "$file"

  if ! installed; then
    temporary+=("$folder/settings.new")
    { prefixed backup "$work/service.env"; prefixed backup-server "$work/server.env"; answers_for_restore; } | plain_tool restored-settings |
      split_settings "$folder/settings.new" || die 'Nothing was changed.'
    use_settings "$folder/settings.new"
    check_ports
    say building >"$folder/restoring"
    : >"$folder/.first-product"
    : >"$folder/.first-person"
    mv -T "$folder/settings.new" "$settings"
    use_settings "$settings"
    set_current
  fi
  temporary+=("$folder/settings.next")
  # Not inside a condition, where a file that cannot be read would count as an empty one.
  { prefixed backup "$work/service.env"; prefixed backup-server "$work/server.env"; } >"$work/answers"
  installed_settings >>"$work/answers"
  plain_tool restored-settings <"$work/answers" | split_settings "$folder/settings.next" || die 'Nothing was changed.'

  start_database
  read_databases
  if listed osedocsign; then
    read_version
    if [ "$found_version" != none ]; then kind=replaces; fi
  fi
  # Nothing out of the file comes near the database that is in use before somebody has said yes to it.
  if [ "$kind" = replaces ]; then
    say 'Trying the backup out in a database of its own.'
    try_out
    check_tool describe-database >"$work/description" || die 'The backup could not be compared with what is in use. Nothing was changed.'
    end_try_out
    say
    say "What changes on $OSEDOCSIGN_ADDRESS when this backup takes the place of the database that is in use:"
    compose run --rm -T --no-deps tools compare-databases osedocsign <"$work/description" || die 'The backup could not be compared with what is in use. Nothing was changed.'
    say
    say 'The database that is in use now is put aside and not deleted. Emails and webhooks are held until you run send-waiting.'
    if people_sign_in; then say 'Until then nobody can sign in here either.'; fi
    confirm "$OSEDOCSIGN_ADDRESS"
  fi
  need_database_space compose exec -T db
  half_restored=yes
  tools prepare-database osedocsign_incoming --empty
  database=osedocsign_incoming
  say 'Restoring beside what is there now.'
  restore_dump compose exec -T db
  use_settings "$folder/settings.next"
  tools migrate-database osedocsign_incoming
  tools check-database osedocsign_incoming || die 'The backup is not good. What was in use has not changed.'
  # Code in the backup ran as the owner of the tables. Its password and settings become ours again before anything goes on with them.
  tools prepare-database osedocsign_incoming
  use_settings "$settings"
  stop_service
  # Before the next line but one: the command that finishes a restore has to be the one of this version.
  set_current
  aside=osedocsign_before_$(date -u +%Y%m%dt%H%M%Sz)
  manifest madeAt >"$folder/.restored"
  printf 'swapping osedocsign_incoming %s %s\n' "$aside" "$kind" >"$folder/restoring.new"
  # From here on the restore only goes forward: whatever happens, the next command finishes it.
  half_restored=''
  mv "$folder/restoring.new" "$folder/restoring"
  finish_swap
  start_service || die 'The database is restored, but the service did not start. See: osedocsign logs app'
  wait_reach || warn "It runs, but $OSEDOCSIGN_ADDRESS cannot be reached yet. Check the DNS record and the ports, then see: osedocsign status"
  if [ "$OSEDOCSIGN_WAY" = behind ]; then proxy_note; fi
  say
  say "Restored: the service runs with the state of $(cat "$folder/.restored")."
  if [ "$kind" = replaces ]; then say "The database from before is kept as $aside. Delete it when you are sure: osedocsign delete-old $aside"
  else say 'Keys that were revoked, webhooks that were deleted and documents that were erased after the backup are back. Nothing on this server knows which ones these are: check your notes.'; fi
  warn 'NOTHING IS SENT YET. First make sure that the old server is off for good. Then run: osedocsign send-waiting'
}
answers_for_restore() {
  printf 'answer PROJECT=%s\n' "$project"
  if [ -n "$way" ]; then printf 'answer WAY=%s\n' "$way"; fi
  if [ -n "$port" ]; then printf 'answer LOCAL_PORT=%s\n' "$port"; fi
  # Never from the backup: a server with a public address must not go on with a certificate for tests.
  printf 'answer CERTIFICATES=%s\n' "${certificates:-public}"
}

say_people() {
  local people
  people=$(tools people)
  [ -n "$people" ] || return 0
  if [ -s "$folder/.restored" ]; then say "These people can sign in again from now on, as it was on $(cat "$folder/.restored"). Anybody you removed after that is back:"
  else say 'These people can sign in again from now on. Anybody you removed after this database was in use is back:'; fi
  say "$people"
  say 'Is this list right? If not, type no, and remove people with: osedocsign person remove EMAIL'
  say 'For the only manager who has a device, use this first: osedocsign person new-device EMAIL'
  say
}

command_send_waiting() {
  open_installation
  guard
  if [ "$OSEDOCSIGN_OUTGOING" = send ]; then say 'Nothing is held. Emails and webhooks go out as usual.'; return; fi
  start_database
  tools waiting
  say
  say_people
  if [ -s "$folder/.restored" ]; then say "This is what was waiting when the backup was made, $(cat "$folder/.restored"), and what came after the restore."; fi
  say 'If the old server went on running after that moment, it has sent some of it already, and those people get it twice.'
  say 'If the old server is still running, both servers write to people from now on, and documents that are signed on one are not on the other.'
  confirm 'the old server is off'
  set_outgoing send
  start_service || die 'The service did not start. See: osedocsign logs app'
  say 'Emails and webhooks go out again.'
}

old_databases() { sed -n 's/^\(osedocsign_before_[0-9]\{8\}t[0-9]\{6\}z\) [0-9].*/\1/p' <<<"$database_list"; }
choose_old() { # Into $old
  old=${args[0]:-}
  read_databases
  if [ -z "$old" ]; then
    say 'Databases that a restore put aside (the name has the time of the restore, UTC):'
    old_databases
    exit 0
  fi
  grep -q -x -- "$old" <<<"$(old_databases)" || die 'There is no database with this name that a restore put aside.'
}

command_use_old() {
  open_installation
  guard
  start_database
  choose_old
  local kept=$folder/settings-${old#osedocsign_}
  [ -d "$kept" ] || die "The settings of this database are not in $kept."
  temporary+=("$folder/settings.next")
  work_folder
  prefixed backup "$kept/accepted.env" >"$work/answers"
  installed_settings >>"$work/answers"
  plain_tool restored-settings <"$work/answers" | split_settings "$folder/settings.next" || die 'Nothing was changed.'
  tools migrate-database "$old"
  say "What changes on $OSEDOCSIGN_ADDRESS:"
  tools compare-databases osedocsign "$old" || die 'The two could not be compared. Nothing was changed.'
  confirm "$OSEDOCSIGN_ADDRESS"
  stop_service
  printf 'swapping %s osedocsign_before_%s replaces\n' "$old" "$(date -u +%Y%m%dt%H%M%Sz)" >"$folder/restoring.new"
  mv "$folder/restoring.new" "$folder/restoring"
  rm -f "$folder/.restored"
  finish_swap
  start_service || die 'The service did not start. See: osedocsign logs app'
  say 'The old database is in use again, and the other one was put aside.'
  held_note
}

command_delete_old() {
  open_installation
  guard
  start_database
  choose_old
  say "This deletes $old with its documents for good."
  confirm "$old"
  tools delete-database "$old" || die 'It could not be deleted.'
  rm -rf "$folder/settings-${old#osedocsign_}"
  say 'Deleted.'
}

fetch_version() { # Into versions/$1
  local wanted=$1 target=$folder/versions/$1 found=$from
  work_folder
  if [ -z "$found" ]; then
    say "Downloading version $wanted."
    curl --fail --silent --show-error --location --proto '=https' --retry 3 --max-time 300 --output "$work/source.tar.gz" \
      "https://github.com/edtrackai/OS-EDOCSIGN/archive/refs/tags/v$wanted.tar.gz" || die "Version $wanted could not be downloaded. Nothing was changed."
    mkdir "$work/source"
    tar -C "$work/source" --strip-components=1 --no-same-owner -xzf "$work/source.tar.gz" || die 'The download is damaged. Nothing was changed.'
    found=$work/source
  fi
  if [ ! -f "$found/server/osedocsign.sh" ] || [ "$(version_of "$found")" != "$wanted" ]; then die "This is not version $wanted of the service. Nothing was changed."; fi
  copy_source "$found" "$target"
}

command_upgrade() {
  local wanted=${args[0]:-} unfinished=''
  wanted=${wanted#v}
  [[ $wanted =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die 'Say which version, for example: osedocsign upgrade 1.2.3'
  open_installation
  if [ -f "$folder/restoring" ]; then guard; fi
  if [ -f "$folder/upgrading" ]; then
    unfinished=$(cut -d' ' -f2 "$folder/upgrading")
    [ "$unfinished" = "$wanted" ] || die "An upgrade to $unfinished was cut off. Finish it first: osedocsign upgrade $unfinished"
  elif [ "$wanted" = "$version" ]; then say "Version $version is installed already."; return
  elif ! at_least "$wanted" "$version"; then die "Version $version is installed, and $wanted is older. Going back needs a backup of that time: see docs/operators.md."; fi
  if [ -z "$unfinished" ] || [ ! -d "$folder/versions/$wanted" ]; then fetch_version "$wanted"; fi
  remove_temporary
  # From here on the new version decides what an upgrade to it needs.
  exec bash "$folder/versions/$wanted/server/osedocsign.sh" --folder "$folder" continue-upgrade
}

# Runs from the new version. Everything can be repeated: until the migration the old version can go on, and after it only the new one.
command_continue_upgrade() {
  local before='' backup='' schema='' word name
  open_installation
  if [ -f "$folder/upgrading" ]; then read -r before word backup schema <"$folder/upgrading" || true; else before=$(version_of "$folder/current"); fi
  [[ $before =~ ^[0-9]+\.[0-9]+\.[0-9]+$ && -d $folder/versions/$before ]] || die "It is not clear which version ran before: see $folder/upgrading. Nothing was changed."
  if [ -n "$backup" ] && { [[ ! $backup =~ ^before-upgrade-from-[a-z0-9.-]+\.backup$ ]] || [ ! -f "$folder/backups/$backup" ]; }; then
    die "The backup that this upgrade made is not in $folder/backups any more: $backup. Put it back and run the command again. Nothing was changed."
  fi
  build_image
  plain_tool check-settings <"$settings/accepted.env" >/dev/null || die 'The new version needs other settings. Nothing was changed: see its CHANGELOG.md and settings/service.env.'
  own_files || die "Version $before goes on as it is, and nothing was changed. Correct this and run the upgrade again."
  printf '%s %s %s %s\n' "$before" "$version" "$backup" "$schema" >"$folder/upgrading"
  # Repairs of these programs come with an upgrade too. Without them it goes on with what is here.
  for name in postgres:16-trixie caddy:2; do docker pull --quiet "$name" >/dev/null 2>&1 || warn "$name could not be downloaded again. The one on this server stays."; done
  say "Stopping version $before."
  stop_service
  start_database
  tools sorting || true
  if [ -z "$backup" ]; then
    say 'Making a backup.'
    data_version=$before
    use_settings "$settings"
    make_backup "before-upgrade-from-$before" || go_back "$before" 'No backup could be made.'
    backup=$made
    data_version=''
    use_settings "$settings"
    printf '%s %s %s\n' "$before" "$version" "$backup" >"$folder/upgrading"
  fi
  # The number of the old database is written down before the migration, because afterwards nobody can ask for it any more.
  if [ -z "$schema" ]; then
    schema=$(tools database-version) && [[ $schema =~ ^[0-9]+$ ]] || go_back "$before" 'The database does not answer.'
    printf '%s %s %s %s\n' "$before" "$version" "$backup" "$schema" >"$folder/upgrading"
  fi
  say 'Bringing the database to the new version.'
  if ! tools migrate-database; then
    # The migration is one step: it finishes or changes nothing. Only the database itself can say which one it was, and no answer is not a yes.
    if [ "$(tools database-version)" = "$schema" ]; then go_back "$before" 'The database could not be brought to the new version.'; fi
    upgrade_failed "$before" "$backup"
  fi
  set_current
  say "Starting version $version."
  start_service || upgrade_failed "$before" "$backup"
  rm "$folder/upgrading"
  # It works. That nobody reaches it from here has causes outside of it, and is no reason to stop it or to go back.
  wait_reach || warn "Version $version works, but $OSEDOCSIGN_ADDRESS cannot be reached from this server. Nothing was stopped. See: osedocsign status"
  say "Version $version runs. The backup from before is $folder/backups/$backup"
  held_note
}

go_back() {
  rm -f "$folder/upgrading"
  warn "$2 Starting version $1 again."
  if bash "$folder/versions/$1/server/osedocsign.sh" --folder "$folder" start; then die "Version $1 runs as before. Nothing was changed."; fi
  die "Version $1 did not start again. See: osedocsign logs app"
}

upgrade_failed() {
  compose stop app || true
  die "Version $version does not run, and the database belongs to it already, or may do so.
To try again after correcting the cause:
  ${sudo}bash $folder/versions/$version/server/osedocsign.sh upgrade $version
To go back to version $1 with the backup that was made before the upgrade:
  ${sudo}bash $folder/versions/$1/server/osedocsign.sh restore $folder/backups/$2
and after that: osedocsign send-waiting"
}

command_allow() {
  ((${#args[@]} == 1)) || die 'Say which address, for example: osedocsign allow https://app.example.com'
  open_installation
  guard
  if unapplied; then die 'settings/service.env has changes that are not in use yet. Take them back, or use them first: osedocsign apply'; fi
  plain_tool allow-frame "${args[0]}" <"$settings/service.env" >"$settings/service.env.new" && [ -s "$settings/service.env.new" ] || { rm -f "$settings/service.env.new"; die 'Nothing was changed.'; }
  mv "$settings/service.env.new" "$settings/service.env"
  accept_settings
  start_database
  start_service || die 'The service did not start again. See: osedocsign logs app'
  say "${args[0]} may show the signing screens."
}

# service.env becomes what is in use. The containers that see the file alone are made again with the next start.
accept_settings() {
  cp "$settings/service.env" "$settings/accepted.env.new"
  sync "$settings/accepted.env.new"
  mv "$settings/accepted.env.new" "$settings/accepted.env"
  use_settings "$settings"
}

command_apply() {
  local said trial=$folder/settings.try
  open_installation
  guard
  said=$(compare_settings) || die 'The service goes on with the settings from before.'
  say "${said%%$'\n'*}"
  start_database
  if [ "${said##*$'\n'}" = keys ]; then
    say 'Keys were changed. Looking whether every document still fits to them.'
    temporary+=("$trial")
    rm -rf "$trial"
    cp -R "$settings" "$trial"
    cp "$trial/service.env" "$trial/accepted.env"
    use_settings "$trial"
    tools check-database || die 'These keys do not fit to the documents. The service goes on with the settings from before.'
    use_settings "$settings"
  fi
  # Otherwise everybody would be signed in again as soon as it is switched on. First this and then the settings: cut off in between, the same command does both.
  if people_sign_in && ! people_sign_in "$settings/service.env"; then
    say 'People no longer sign in here. Signing everybody out.'
    stop_service
    tools end-sign-ins || { start_service; die 'Nobody was signed out. The service goes on with the settings from before.'; }
  fi
  cp "$settings/accepted.env" "$settings/accepted.env.before"
  accept_settings
  if ! start_service; then
    mv "$settings/accepted.env.before" "$settings/accepted.env"
    use_settings "$settings"
    start_service || die 'The service did not start with these settings, and not with the ones from before. See: osedocsign logs app'
    die 'The service did not start with these settings. It goes on with the ones from before.'
  fi
  rm "$settings/accepted.env.before"
  say 'The service uses the settings in service.env.'
  if [ "${said##*$'\n'}" = keys ]; then say 'If you replaced LINK_KEY, send new links now: osedocsign operator reissue-links'; fi
}

command_operator() {
  local name=${args[0]:-} program=dist/cli/index.js service_on=1 run=(compose run --rm --no-deps) status=0
  case $name in
    retry-failed) program=dist/index.js ;;
    end-failed | account | close-account | reopen-account | erase-account | closed-accounts) ;;
    reissue-links | delete-request | delete-document | delete-batch | delete-template) service_on=0 ;;
    *) die 'Use one of: retry-failed, end-failed, reissue-links, delete-request, delete-document, delete-batch, delete-template, account, close-account, reopen-account, erase-account, closed-accounts. See docs/operators.md.' ;;
  esac
  open_installation
  guard
  start_database
  # These five need the service to be off, as docs/operators.md says.
  if ((!service_on)); then stop_service; fi
  # The service warns about a database without encryption, and this one is on a network that nothing else can reach.
  if [ -n "$confirmation" ]; then printf '%s\n' "$confirmation" | "${run[@]}" -T --entrypoint node tools "$program" "${args[@]}" 2> >(grep -v 'sslmode=disable' >&2) || status=$?
  elif [ -t 0 ]; then
    say 'A warning about a connection without encryption is normal here: the database is on a network inside this computer.'
    "${run[@]}" --entrypoint node tools "$program" "${args[@]}" || status=$?
  else "${run[@]}" -T --entrypoint node tools "$program" "${args[@]}" 2> >(grep -v 'sslmode=disable' >&2) || status=$?; fi
  if ((!service_on)); then start_service || die 'The service did not start again. See: osedocsign logs app'; fi
  exit "$status"
}

new_password() {
  new=$(head -c 24 /dev/urandom | od -An -vtx1 | tr -d ' \n')
  [ ${#new} = 48 ] || die 'No password could be made. Nothing was changed.'
}

# First into the files, one after the other, and then into the database. Cut off anywhere, the same command makes everything fit again:
# it does not need the passwords from before, because the administrator can come in from inside the container.
command_check_mail() {
  ((${#args[@]} <= 1)) || die 'Give one email address, or none.'
  open_installation
  guard
  changes_note
  # The reason is on the screen already.
  tools check-mail "${args[@]}" || exit 1
  say 'The mail server takes the user name and the password.'
  if [ "${#args[@]}" = 1 ]; then say "It also took a test email for ${args[0]}. Look whether it arrives, also among unwanted mail."
  else say 'To see whether an email arrives: osedocsign check-mail you@example.com'; fi
}

command_new_passwords() {
  local file line new service owner admin
  open_installation
  guard
  new_password; service=$new
  new_password; owner=$new
  new_password; admin=$new
  for file in service accepted admin; do
    while IFS= read -r line || [ -n "$line" ]; do
      if [[ $line =~ ^(DATABASE_URL=postgres://[a-z_]+:)[A-Za-z0-9]+(@.*)$ ]]; then line=${BASH_REMATCH[1]}$service${BASH_REMATCH[2]}
      elif [[ $line =~ ^(ADMIN_DATABASE_URL=postgres://[a-z_]+:)[A-Za-z0-9]+(@.*)$ ]]; then line=${BASH_REMATCH[1]}$owner${BASH_REMATCH[2]}
      elif [[ $line == POSTGRES_PASSWORD=* ]]; then line=POSTGRES_PASSWORD=$admin; fi
      printf '%s\n' "$line"
    done <"$settings/$file.env" >"$settings/$file.env.new"
  done
  grep -q -F "$service" "$settings/service.env.new" && grep -q -F "$service" "$settings/accepted.env.new" && [ "$(grep -c -F -e "$owner" -e "$admin" "$settings/admin.env.new")" = 2 ] ||
    { rm -f "$settings"/*.env.new; die 'The settings of this server have no complete database connection. Nothing was changed.'; }
  printf 'PGUSER=osedocsign_migrator\nPGPASSWORD=%s\n' "$owner" >"$settings/owner.env.new"
  sync "$settings"/*.env.new
  warn 'If this is cut off, run the same command again.'
  stop_service
  for file in service accepted admin owner; do mv "$settings/$file.env.new" "$settings/$file.env"; done
  use_settings "$settings"
  start_database
  printf "SET log_min_error_statement='panic';\nSET log_statement='none';\nALTER ROLE postgres PASSWORD '%s';\n" "$admin" |
    compose exec -T db psql -q -v ON_ERROR_STOP=1 -U postgres -d postgres || die 'The database did not take the new password. Run the same command again.'
  tools prepare-database || die 'The database did not take the new passwords. Run the same command again.'
  start_service || die 'The service did not start. Run the same command again, or see: osedocsign logs app'
  say 'The database has new passwords, and the service uses them. The ones from before no longer work.'
}

simple_tool() { open_installation; guard; start_database; tools "$command" "${args[@]}"; }

case $command in
  install) command_install ;;
  status) command_status ;;
  product | products | new-key | revoke | company | end-sign-ins) simple_tool ;;
  # The program has a command of the same name for people who know the ids.
  person) command=server-person; simple_tool ;;
  allow) command_allow ;;
  apply) command_apply ;;
  check-mail) command_check_mail ;;
  new-passwords) command_new_passwords ;;
  backup) command_backup ;;
  export) command_export ;;
  check-backup) command_check_backup ;;
  restore) command_restore ;;
  send-waiting) command_send_waiting ;;
  use-old) command_use_old ;;
  delete-old) command_delete_old ;;
  upgrade) command_upgrade ;;
  continue-upgrade) command_continue_upgrade ;;
  operator) command_operator ;;
  start) open_installation; guard; start_database; start_service || die 'The service did not start. See: osedocsign logs app'; say 'The service runs.'; held_note ;;
  stop) open_installation; compose stop; say 'The service is off.' ;;
  logs) open_installation; exec 8>&-; compose logs --tail 200 "${args[@]}" ;;
  help | --help | -h) usage ;;
  *) usage >&2; exit 1 ;;
esac
