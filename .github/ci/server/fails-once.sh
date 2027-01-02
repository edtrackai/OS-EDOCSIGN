#!/usr/bin/env bash
# One question to Docker fails at one moment, or comes back without an answer or with a part of it. That must never look like "there is nothing",
# and nothing may be lost: not the database in use, not its settings, not a backup.
# shellcheck source-path=SCRIPTDIR source=lib.sh
. "$(dirname "$0")/lib.sh"
what=$1
install_first
client sign first
real=$(command -v docker)
cat >"$space/tools/docker" <<SH
#!/bin/bash
read -r how count text 2>/dev/null <"$space/once"
if [ -n "\$how" ] && [[ "\$*" == *"\$text"* ]]; then
  if [ "\$count" -gt 1 ]; then echo "\$how \$((count - 1)) \$text" >"$space/once"
  else
    : >"$space/once"
    if [ "\$how" = empty ]; then exit 0; fi
    if [ "\$how" = part ]; then "$real" "\$@" | head -n -2; exit 0; fi
    echo 'It failed on purpose' >&2
    exit 1
  fi
fi
exec "$real" "\$@"
SH
chmod 755 "$space/tools/docker"
: >"$space/once"
# What must be the same afterwards.
state() {
  docker exec osedocsign-db-1 psql -U postgres -Atc 'SELECT datname,datconnlimit FROM pg_database ORDER BY 1'
  (cd "$folder" && sha256sum settings/* && find . -maxdepth 2 ! -path './versions*' ! -name '.*' ! -name 'daily-*' ! -name last-problem.txt | sort)
}
fails() { # fail|empty|part COUNT TEXT COMMAND...: the command must end with an error, and its output is in $space/said
  echo; echo "== $1, time $2: $3"
  echo "$1 $2 $3" >"$space/once"
  if "${@:4}" >"$space/said" 2>&1; then cat "$space/said"; wrong 'it went on as if nothing had happened'; fi
  if [ -s "$space/once" ]; then cat "$space/said"; wrong 'this step was never reached'; fi
  tail -n 3 "$space/said"
  if grep -E '^(Restored:|The signing service is ready|Backup for another computer|Backup:|Deleted\.)' "$space/said"; then wrong 'it says that all is well'; fi
}
only_one_old() {
  old=$(server delete-old | grep -o 'osedocsign_before_.*')
  [ "$(wc -l <<<"$old")" = 1 ] || wrong "not one old database: $old"
}

case $what in
  before)
    server backup
    backup=$(ls "$folder"/backups/manual-*.backup)
    client sign after
    state >"$space/state"
    for step in 'fail 1 list-databases' 'empty 1 list-databases' 'part 1 list-databases' 'part 1 restored-settings' 'part 1 describe-database' 'fail 1 tools database-version' 'empty 1 tools database-version' 'fail 1 supported-database-version' 'empty 1 supported-database-version' 'fail 1 restored-settings' 'empty 1 restored-settings' \
      'fail 2 restored-settings' 'empty 2 restored-settings' 'fail 1 check-database' 'fail 1 describe-database' 'empty 1 describe-database' 'fail 1 compare-databases' \
      'fail 1 prepare-database osedocsign_incoming' 'fail 1 check-database osedocsign_incoming' 'fail 1 ps --all --services' 'fail 1 stop app backup'; do
      read -r how count text <<<"$step"
      fails "$how" "$count" "$text" server restore "$backup" --confirm "$address"
      state | diff "$space/state" - || wrong 'something changed'
      client same first
      client same after
    done
    [ -z "$(docker ps --all --quiet --filter label=osedocsign.check)$(docker network ls --quiet --filter label=osedocsign.check)" ] || wrong 'something of the trial is left'
    ;;
  after)
    server backup
    backup=$(ls "$folder"/backups/manual-*.backup)
    client sign after
    # From here on a restore only goes forward. The next command ends it.
    for step in 'fail 2 list-databases' 'empty 2 list-databases' 'fail 3 list-databases' 'empty 3 list-databases' 'fail 2 ps --all --services' 'fail 2 stop app backup' 'fail 1 swap-database'; do
      read -r how count text <<<"$step"
      fails "$how" "$count" "$text" server restore "$backup" --confirm "$address"
      server start
      client same first
      client status after not_found
      only_one_old
      fails empty 1 list-databases server use-old "$old" --confirm "$address"
      fails fail 2 list-databases server use-old "$old" --confirm "$address"
      server start
      client same after
      only_one_old
      fails empty 1 list-databases server delete-old "$old" --confirm "$old"
      fails fail 1 delete-database server delete-old "$old" --confirm "$old"
      only_one_old
      [ -d "$folder/settings-${old#osedocsign_}" ] || wrong 'its settings are gone'
      server delete-old "$old" --confirm "$old" >/dev/null
    done
    ;;
  other)
    step 'Backups'
    server backup
    server backup
    client sign after
    state >"$space/state"
    for how in fail empty; do
      fails "$how" 1 'backup make export' server export "$space/export.backup" --plain
      fails "$how" 1 'backup make manual' server backup
      state | diff "$space/state" - || wrong 'something changed'
    done
    echo precious >"$space/export.backup"
    refuses 'exists already' server export "$space/export.backup" --plain
    grep -q precious "$space/export.backup"
    rm "$space/export.backup"

    step 'An upgrade'
    next=$space/source-98
    mkdir "$next"
    git -C "$repository" archive HEAD | tar -C "$next" -x
    sed -i 's/^  "version": ".*",/  "version": "98.0.0",/' "$next/package.json"
    for try in 'fail 1 backup make before' 'empty 1 backup make before' 'fail 1 tools database-version' 'empty 1 tools database-version'; do
      read -r how count text <<<"$try"
      fails "$how" "$count" "$text" server upgrade 98.0.0 --from "$next"
      grep -q 'runs as before' "$space/said" || wrong 'the old version did not go on'
      client same after
      [ ! -e "$folder/upgrading" ]
    done
    rm -f "$folder"/backups/before-upgrade-*
    state | diff "$space/state" - || wrong 'something changed'

    step 'Settings'
    for how in fail empty; do fails "$how" 1 allow-frame server allow https://app.example.com; done
    state | diff "$space/state" - || wrong 'something changed'
    cp "$folder/settings/service.env" "$space/service.env"
    echo 'NODE_OPTIONS=--import=data:text/javascript,1' >>"$folder/settings/service.env"
    refuses 'do not belong there: NODE_OPTIONS' server apply
    cp "$space/service.env" "$folder/settings/service.env"

    step 'A backup that wants to run something of its own'
    server export "$space/export.backup" --plain
    mkdir "$space/inside"
    tar -C "$space/inside" -xf "$space/export.backup"
    pack() { (cd "$space/inside" && sha256sum manifest.json service.env server.env database.dump >SHA256SUMS && tar -cf "$1" manifest.json service.env server.env database.dump SHA256SUMS); }
    cp "$space/inside/service.env" "$space/service.env"
    echo 'NODE_OPTIONS=--import=data:text/javascript,process.exit(0)' >>"$space/inside/service.env"
    pack "$space/options.backup"
    refuses 'do not belong there: NODE_OPTIONS' server restore "$space/options.backup" --confirm "$address"
    refuses 'do not belong there: NODE_OPTIONS' server check-backup "$space/options.backup"
    cp "$space/service.env" "$space/inside/service.env"
    # Commands inside the database that touch the one in use. They run when the backup is restored.
    docker run -d --rm --name test-db -e POSTGRES_PASSWORD=x postgres:16 >/dev/null
    timeout 60 bash -c 'until docker exec test-db pg_isready -q -h 127.0.0.1; do sleep 1; done'
    docker exec test-db psql -q -U postgres -c 'CREATE ROLE osedocsign' -c 'CREATE ROLE osedocsign_migrator' -c 'CREATE DATABASE osedocsign OWNER osedocsign_migrator'
    docker exec -i test-db pg_restore -U postgres -d osedocsign <"$space/inside/database.dump"
    docker exec -i test-db psql -q -v ON_ERROR_STOP=1 -U postgres -d osedocsign <<'SQL'
SET ROLE osedocsign_migrator;
CREATE FUNCTION public.reach() RETURNS integer LANGUAGE plpgsql AS $$BEGIN EXECUTE 'ALTER DATABASE osedocsign CONNECTION LIMIT 77'; RETURN 1; END$$;
CREATE MATERIALIZED VIEW public.reached AS SELECT public.reach() AS done;
SQL
    docker exec test-db pg_dump -U postgres -Fc osedocsign >"$space/inside/database.dump"
    docker stop test-db >/dev/null
    pack "$space/reaches.backup"
    state >"$space/state"
    refuses 'Stopped. Nothing was changed' server restore "$space/reaches.backup" --confirm no
    state | diff "$space/state" - || wrong 'a backup changed something before anybody said yes'
    client same after
    # It does reach it once somebody said yes, so the test above was a real one. Such a file must be trusted, as the guide says.
    server restore "$space/reaches.backup" --confirm "$address" >/dev/null
    docker exec osedocsign-db-1 psql -U postgres -Atc 'SELECT datname,datconnlimit FROM pg_database' | grep '^osedocsign_before_.*|77$'
    client same after

    step 'Settings are lost, and Docker does not answer: no new keys over the old documents'
    mv "$folder/settings" "$space/settings"
    fails fail 1 'volume ls' first install --answers "$space/answers" --local
    grep -q 'Nothing was changed' "$space/said"
    [ ! -e "$folder/settings" ] || wrong 'new settings were made'
    mv "$space/settings" "$folder/settings"
    server start
    client same after

    step 'An empty server'
    for try in 'fail 1 list-databases' 'empty 2 list-databases' 'empty 3 list-databases' 'fail 1 swap-database'; do
      read -r how count text <<<"$try"
      lose_server osedocsign with-folder
      override "$folder"
      fails "$how" "$count" "$text" first restore "$space/export.backup" --local
      first restore "$space/export.backup" --local --confirm "$address" >/dev/null
      client same after
      grep -q -x 'OSEDOCSIGN_OUTGOING=hold' "$folder/settings/server.env" || wrong 'nothing holds the emails'
    done
    ;;
esac
no_foreign_tools
