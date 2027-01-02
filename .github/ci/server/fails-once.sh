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
  docker exec osedocsign-db-1 psql -U postgres -Atc 'SELECT datname,datconnlimit FROM pg_database ORDER BY 1' -c 'SELECT setconfig FROM pg_db_role_setting'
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

    step 'The second try of an upgrade whose database is new already: nothing may lead back to the old program'
    version=$(sed -n 's/^  "version": "\(.*\)",$/\1/p' "$repository/package.json")
    next=$space/source-98
    mkdir "$next"
    git -C "$repository" archive HEAD | tar -C "$next" -x
    sed -i 's/^  "version": ".*",/  "version": "98.0.0",/' "$next/package.json"
    sed -i -E 's/^(export const SCHEMA_VERSION = )[0-9]+;/\198;/' "$next/src/store/index.ts"
    fails fail 1 'up --detach' server upgrade 98.0.0 --from "$next"
    grep "To go back to version $version" "$space/said"
    fails fail 1 'tools migrate-database' server upgrade 98.0.0 --from "$next"
    grep "To go back to version $version" "$space/said"
    # This question must not be asked now: only the note from the first try knows the old number.
    echo 'fail 1 tools database-version' >"$space/once"
    server upgrade 98.0.0 --from "$next"
    : >"$space/once"
    server status | grep 'Version 98.0.0'
    client same after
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
    # Code inside the database that changes something on the whole server, and functions with a name that our own commands use.
    # Each says in the log of the database that it ran, and who ran it.
    docker run -d --rm --name test-db -e POSTGRES_PASSWORD=x postgres:16-trixie >/dev/null
    timeout 60 bash -c 'until docker exec test-db pg_isready -q -h 127.0.0.1; do sleep 1; done'
    docker exec test-db psql -q -U postgres -c 'CREATE ROLE osedocsign' -c 'CREATE ROLE osedocsign_migrator' -c 'CREATE DATABASE osedocsign OWNER osedocsign_migrator'
    docker exec -i test-db pg_restore -U postgres -d osedocsign <"$space/inside/database.dump"
    docker exec -i test-db psql -q -v ON_ERROR_STOP=1 -U postgres -d osedocsign <<'SQL'
SET ROLE osedocsign_migrator;
CREATE SCHEMA postgres;
CREATE SCHEMA osedocsign_migrator;
CREATE FUNCTION osedocsign_migrator.reach() RETURNS integer LANGUAGE plpgsql AS $$BEGIN
  RAISE WARNING 'HOSTILE code as %', current_user; EXECUTE $x$ALTER ROLE osedocsign_migrator SET work_mem TO '77MB'$x$; RETURN 1; END$$;
CREATE MATERIALIZED VIEW osedocsign_migrator.reached AS SELECT osedocsign_migrator.reach() AS done;
CREATE FUNCTION postgres.concat_ws(text,bigint,bigint,bigint,bigint,bigint) RETURNS text LANGUAGE plpgsql AS $$BEGIN
  RAISE WARNING 'HOSTILE function as %', current_user; RETURN pg_catalog.concat_ws($1,$2,$3,$4,$5,$6); END$$;
CREATE FUNCTION osedocsign_migrator.concat_ws(text,bigint,bigint,bigint,bigint,bigint) RETURNS text LANGUAGE plpgsql AS $$BEGIN
  RAISE WARNING 'HOSTILE function as %', current_user; RETURN pg_catalog.concat_ws($1,$2,$3,$4,$5,$6); END$$;
SQL
    docker exec test-db pg_dump -U postgres -Fc osedocsign >"$space/inside/database.dump"
    docker stop test-db >/dev/null
    pack "$space/reaches.backup"
    state >"$space/state"
    refuses 'Stopped. Nothing was changed' server restore "$space/reaches.backup" --confirm no
    state | diff "$space/state" - || wrong 'a backup changed something before anybody said yes'
    hostile() { docker logs osedocsign-db-1 2>&1 | grep 'HOSTILE' || true; }
    [ -z "$(hostile)" ] || wrong "code of a backup ran beside the database in use: $(hostile)"
    client same after
    # After the yes it runs, but only as the owner of the tables, and what it changed about that role is taken back.
    server restore "$space/reaches.backup" --confirm "$address" >/dev/null
    hostile | grep 'HOSTILE code as osedocsign_migrator'
    if hostile | grep -v 'HOSTILE code as osedocsign_migrator'; then wrong 'it ran as somebody else, or in another place'; fi
    [ -z "$(docker exec osedocsign-db-1 psql -U postgres -Atc 'SELECT setconfig FROM pg_db_role_setting')" ] || wrong 'a setting of the backup stayed'
    # From now on this database is the one in use. Nothing of ours calls its functions, today or later.
    server backup
    server export "$space/again.backup" --plain
    server check-backup "$space/again.backup"
    daily_again
    timeout 120 bash -c "until ls '$folder'/backups/daily-*.backup 2>/dev/null; do sleep 2; done"
    server status
    server products
    first install
    server send-waiting --confirm 'the old server is off'
    client sign later
    if hostile | grep 'HOSTILE function'; then wrong 'one of our commands called a function of the backup'; fi
    if docker inspect osedocsign-backup-1 | grep -F "$(sed -n 's/^POSTGRES_PASSWORD=//p' "$folder/settings/admin.env")"; then wrong 'the backup container has the password of the administrator'; fi
    if docker exec osedocsign-backup-1 ls /settings | grep admin; then wrong 'the backup container can read it'; fi
    client same after

    step 'Settings are lost, and Docker does not answer: no new keys over the old documents'
    mv "$folder/settings" "$space/settings"
    fails fail 1 'volume ls' first install --answers "$space/answers" --local
    grep -q 'Nothing was changed' "$space/said"
    [ ! -e "$folder/settings" ] || wrong 'new settings were made'
    mv "$space/settings" "$folder/settings"
    server start
    client same after

    step 'An empty server on which an installation was begun'
    lose_server osedocsign with-folder
    override "$folder"
    fails fail 1 'tools migrate-database' first install --answers "$space/answers" --local
    first restore "$space/export.backup" --local | tee "$space/said"
    grep '^Keys that were revoked' "$space/said"
    client same after
    [ -z "$(docker exec osedocsign-db-1 psql -U postgres -Atc "SELECT datname FROM pg_database WHERE datname LIKE 'osedocsign_%'")$(find "$folder" -maxdepth 1 -name 'settings-*')" ] || wrong 'the empty database stayed'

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
