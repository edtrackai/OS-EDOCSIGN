#!/usr/bin/env bash
# Runs inside the PostgreSQL container, for the daily backup and for the commands of osedocsign.sh.
#   backup.sh daily        makes one each day and keeps the newest 14 of these
#   backup.sh make KIND    makes one now, and its name is the only thing on the output
# A backup is a tar file with exactly: manifest.json service.env server.env database.dump SHA256SUMS
set -Eeuo pipefail
umask 077
cd /backups
[ "$PGUSER" != postgres ] && [ "$PGOPTIONS" = "-c search_path=pg_catalog" ] || { echo 'This must work as the owner of the tables' >&2; exit 1; }
keep=14
hour=2

fail() { echo "$*" >&2; exit 1; }
megabytes() { echo $((($1 + 1048575) / 1048576)); }

make_backup() {
  local kind=$1 size free need stamp name snapshot counts looks manifest table expected found tables
  [[ $kind =~ ^[a-z0-9.-]+$ ]] || fail 'Wrong kind of backup'
  # One at a time, also when the daily one and a command meet.
  exec 9>.lock
  flock -w 7200 9 || fail 'Another backup is still running'
  rm -rf .unfinished.*

  size=$(psql -XAtqc 'SELECT pg_database_size(current_database())')
  free=$(df -PB1 . | awk 'NR==2 {print $4}')
  # The database once by itself and once inside the finished file, and some room for everything else.
  need=$((size * 23 / 10 + 200 * 1048576))
  ((free >= need)) || fail "Not enough space for a backup: $(megabytes "$free") MB are free and it needs $(megabytes "$need") MB. No old backup was removed."

  stamp=$(date -u +%Y%m%dt%H%M%Sz)
  name=$kind-$stamp.backup
  # Not local: it is removed when the script ends, whatever happens.
  work=$(mktemp -d .unfinished.XXXXXX)
  trap 'rm -rf "$work"' EXIT

  # The counts and the dump see the database at the same moment, while the service goes on working.
  coproc SQL { psql -XAtq -v ON_ERROR_STOP=1 -v version="$SERVICE_VERSION"; }
  # shellcheck disable=SC2153 # Bash makes SQL from the line above.
  local read_from=${SQL[0]} write_to=${SQL[1]}
  echo 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SELECT pg_export_snapshot();' >&"$write_to"
  read -r snapshot <&"$read_from" || fail 'The database did not answer'
  cat >&"$write_to" <<'SQL'
SELECT concat_ws(' ',(SELECT count(*) FROM esign.accounts),(SELECT count(*) FROM esign.keys),(SELECT count(*) FROM esign.documents),
  (SELECT count(*) FROM esign.requests),(SELECT count(*) FROM esign.evidence));
SELECT json_build_object('format',1,'service',:'version'::text,'databaseVersion',(SELECT version FROM esign.schema_version),
  'madeAt',to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"'),'databaseBytes',pg_database_size(current_database()),
  'accounts',(SELECT count(*) FROM esign.accounts),'documents',(SELECT count(*) FROM esign.documents),
  'requests',(SELECT count(*) FROM esign.requests),'finished',(SELECT count(*) FROM esign.requests WHERE data->'request'->>'status'='completed'));
SQL
  # A backup before an upgrade is made by the new version, and the old database has no logos yet.
  cat >&"$write_to" <<'SQL'
SELECT to_regclass('esign.looks') IS NOT NULL AS looks \gset
\if :looks
SELECT count(*) FROM esign.looks;
\else
SELECT 'none';
\endif
SQL
  read -r counts <&"$read_from" || fail 'The database has no documents table'
  read -r manifest <&"$read_from" || fail 'The database did not answer'
  read -r looks <&"$read_from" || fail 'The database did not answer'
  tables=(accounts keys documents requests evidence)
  if [ "$looks" != none ]; then tables+=(looks) counts+=" $looks"; fi
  printf '%s\n' "$manifest" >"$work/manifest.json"
  pg_dump --format=custom --snapshot="$snapshot" --file="$work/database.dump"
  echo 'COMMIT;' >&"$write_to"
  exec {write_to}>&-

  cp /settings/service.env /settings/server.env "$work/"
  (cd "$work" && sha256sum manifest.json service.env server.env database.dump >SHA256SUMS)
  tar -C "$work" --owner=0 --group=0 --mode=600 -cf "$work/$name" manifest.json service.env server.env database.dump SHA256SUMS

  # Look at it again: every row of these tables is there, all of the dump can be read, and the file holds what was put into it.
  for table in "${tables[@]}"; do
    expected=${counts%% *}
    counts=${counts#* }
    found=$(pg_restore --data-only --schema=esign --table="$table" --file=- "$work/database.dump" |
      awk '/^COPY /{rows=1;next} /^\\\.$/{rows=0} rows{count++} END{print count+0}')
    [ "$found" = "$expected" ] || fail "The new backup was not complete ($table: $found of $expected)"
  done
  pg_restore --file=/dev/null "$work/database.dump"
  rm "$work/database.dump"
  mkdir "$work/again"
  tar -C "$work/again" -xf "$work/$name"
  (cd "$work/again" && sha256sum --check --quiet --strict SHA256SUMS) >&2
  rm -r "$work/again"

  chown --reference=/backups "$work/$name" .lock
  sync "$work/$name"
  mv "$work/$name" "$name"
  rm -rf "$work"
  echo "$name"
}

daily() {
  local found
  trap 'exit 0' TERM INT
  while :; do
    shopt -s nullglob
    found=(daily-"$(date -u +%Y%m%d)"t*.backup)
    shopt -u nullglob
    # The first one soon after the installation, and then each day after two in the morning (UTC).
    if [ ${#found[@]} = 0 ] && { ! compgen -G 'daily-*.backup' >/dev/null || [ "$(date -u +%-H)" -ge "$hour" ]; }; then
      # In a process of its own, because bash ignores failures inside a condition.
      if bash "$0" make daily >.last 2>.problem; then
        echo "made $(cat .last)"
        rm -f .problem last-problem.txt
        # Old ones go only after the new one was looked at again.
        find . -maxdepth 1 -name 'daily-*.backup' -printf '%f\n' | sort -r | tail -n +$((keep + 1)) | while IFS= read -r old; do rm -- "$old"; done
      else
        { date -u +%Y-%m-%dT%H:%M:%SZ; cat .problem; } >last-problem.txt
        chown --reference=/backups last-problem.txt
        echo "no backup: $(tr '\n' ' ' <.problem)" >&2
        sleep 3300 &
        wait $!
      fi
      rm -f .last .problem
    fi
    sleep 300 &
    wait $!
  done
}

case ${1:-} in
  daily) daily ;;
  make) make_backup "${2:?Say which kind}" ;;
  *) fail 'Use: daily, or: make KIND' ;;
esac
