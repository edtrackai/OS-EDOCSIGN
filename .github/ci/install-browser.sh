#!/usr/bin/env bash
set -euo pipefail
record=$(jq -ce --arg name "$1" '.[] | select(.name == $name)' .github/ci/browsers.json)
target=$(mktemp -d)
fetch_archive() {
  local url=$1 hash=$2 archive="$target/archive"
  curl --fail --silent --show-error --location --max-time 90 --retry 2 "$url" -o "$archive"
  printf '%s  %s\n' "$hash" "$archive" | sha256sum --check --strict
  case "$url" in
    *.zip) unzip -q "$archive" -d "$target" ;;
    *.tar.xz) tar -xJf "$archive" -C "$target" ;;
    *.tar.gz) tar -xzf "$archive" -C "$target" ;;
    *) exit 1 ;;
  esac
  rm "$archive"
}
fetch_archive "$(jq -r .archive <<< "$record")" "$(jq -r .sha256 <<< "$record")"
fetch_archive "$(jq -r .driverArchive <<< "$record")" "$(jq -r .driverSha256 <<< "$record")"
browser="$target/$(jq -r .binary <<< "$record")"
driver="$target/$(jq -r .driver <<< "$record")"
"$browser" --version
"$driver" --version
printf 'OLD_BROWSER=%s\nOLD_BROWSER_BINARY=%s\nOLD_BROWSER_DRIVER=%s\n' "$(jq -r .browser <<< "$record")" "$browser" "$driver" >> "$GITHUB_ENV"
