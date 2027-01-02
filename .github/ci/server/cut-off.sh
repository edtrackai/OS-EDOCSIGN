#!/usr/bin/env bash
# The computer stops in the middle of a command, before and after each step. Running it again always ends well.
# shellcheck source-path=SCRIPTDIR source=lib.sh
. "$(dirname "$0")/lib.sh"
what=$1
when=$2
install_first
client sign first
real=$(command -v docker)
# This docker kills the whole command at the chosen step, as a power cut would: nothing can clean up.
cat >"$space/tools/docker" <<SH
#!/bin/bash
step=\$(cat "$space/cut" 2>/dev/null)
if [ -n "\$step" ] && [[ "\$*" == *"\${step#* }"* ]]; then
  if [ "\${step%% *}" = after ]; then "$real" "\$@"; fi
  : >"$space/cut"
  kill -KILL -- "-\$(ps -o pgid= \$\$ | tr -d ' ')"
fi
exec "$real" "\$@"
SH
chmod 755 "$space/tools/docker"
cut_off() { # before|after TEXT COMMAND...
  echo "$1 $2" >"$space/cut"
  echo; echo "== cut off $1: $2"
  # A process group of its own, so that only the command dies.
  if PATH="$space/tools:$PATH" setsid --wait bash "${@:3}" </dev/null >"$space/cut-output" 2>&1; then wrong 'the command was not cut off'; fi
  if [ -s "$space/cut" ]; then cat "$space/cut-output"; wrong 'this step was never reached'; fi
}

case $what in
  install)
    for at in 'new-settings' 'check-mail' '--wait-timeout 300 db' 'prepare-database' 'migrate-database' 'up --detach' ' product '; do
      lose_server osedocsign with-folder
      override "$folder"
      cut_off "$when" "$at" "$repository/server/osedocsign.sh" install --folder "$folder" --answers "$space/answers" --local
      if [ -d "$folder/settings" ]; then cp "$folder/settings/service.env" "$space/kept"; else rm -f "$space/kept"; fi
      first install --answers "$space/answers" --local >"$space/said"
      if [ -e "$space/kept" ]; then cmp "$space/kept" "$folder/settings/service.env" || wrong 'new keys were made over the old ones'; fi
      grep -q '^Key: esk_' "$space/said" || wrong 'the key of the product was not shown'
      server products >"$space/products"
      [ "$(grep -c acc_ "$space/products")" = 1 ] || wrong 'there are two products'
      [ "$(grep key_ "$space/products" | grep -c -v REVOKED)" = 1 ] || wrong 'a key that nobody saw still works'
    done
    product_key
    client sign last
    ;;
  restore)
    server backup
    backup=$(ls "$folder"/backups/manual-*.backup)
    client sign after
    for at in 'describe-database' 'prepare-database osedocsign_incoming' 'pg_restore' 'check-database osedocsign_incoming' 'stop app backup' 'swap-database' 'up --detach'; do
      cut_off "$when" "$at" "$folder/osedocsign" restore "$backup" --confirm "$address"
      # Any command ends what was begun. If the swap had not begun, the state from before is still in use.
      server start
      if client status after completed; then
        client same first
        server restore "$backup" --confirm "$address" >/dev/null
      fi
      client same first
      client status after not_found
      [ ! -e "$folder/restoring" ] && [ ! -e "$folder/settings.next" ] || wrong 'something unfinished is left'
      old=$(server delete-old | grep -o 'osedocsign_before_.*')
      [ "$(wc -l <<<"$old")" = 1 ] || wrong "not one old database: $old"
      server use-old "$old" --confirm "$address" >/dev/null
      client same after
      old=$(server delete-old | grep -o 'osedocsign_before_.*')
      server delete-old "$old" --confirm "$old" >/dev/null
    done
    ;;
  restore-empty)
    # An export works with a copy of the backup that has no password. A cut must not leave it there.
    echo 'a password for the export' >"$space/password"
    cp "$(server backup | sed -n 's/^Backup: //p')" "$folder/backups/export-of-mine.backup"
    cut_off "$when" encrypt-backup "$folder/osedocsign" export --password-file "$space/password"
    ls "$folder"/backups/export-2*.backup
    server start 2>&1 | grep 'An export was cut off'
    [ -z "$(ls "$folder"/backups/export-2* "$folder"/exports/* 2>/dev/null)" ] || wrong 'an unfinished export is left'
    [ -e "$folder/backups/export-of-mine.backup" ] || wrong 'a file of the operator was removed'
    server export --plain "$space/export.backup"
    for at in 'restored-settings' '--wait-timeout 300 db' 'prepare-database osedocsign_incoming' 'pg_restore' 'swap-database' 'up --detach'; do
      lose_server osedocsign with-folder
      override "$folder"
      cut_off "$when" "$at" "$repository/server/osedocsign.sh" restore "$space/export.backup" --folder "$folder" --local
      first restore "$space/export.backup" --local --confirm "$address" >/dev/null
      client same first
      grep -q -x 'OSEDOCSIGN_OUTGOING=hold' "$folder/settings/server.env" || wrong 'nothing holds the emails'
      [ ! -e "$folder/restoring" ] || wrong 'something unfinished is left'
    done
    ;;
  upgrade)
    number=98
    for at in 'build --tag' 'check-settings' 'stop app backup' 'backup make before' 'migrate-database' 'up --detach'; do
      number=$((number + 1))
      next=$space/source
      rm -rf "$next"
      mkdir "$next"
      git -C "$repository" archive HEAD | tar -C "$next" -x
      sed -i "s/^  \"version\": \".*\",/  \"version\": \"$number.0.0\",/" "$next/package.json"
      sed -i -E "s/^(export const SCHEMA_VERSION = )[0-9]+;/\1$number;/" "$next/src/store/index.ts"
      cut_off "$when" "$at" "$folder/osedocsign" upgrade "$number.0.0" --from "$next"
      server upgrade "$number.0.0" --from "$next" >/dev/null
      server status | grep "Version $number.0.0"
      client same first
      [ ! -e "$folder/upgrading" ] || wrong 'something unfinished is left'
    done
    ;;
esac
