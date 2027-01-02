#!/usr/bin/env bash
# system-packages.sh FOLDER COMMAND...: install system packages with COMMAND, which uses apt, and keep their files in FOLDER.
# When FOLDER has the files of an earlier run, they are installed without the network. If that fails, COMMAND runs as usual. As root.
set -euo pipefail
folder=$1
shift
archives=/var/cache/apt/archives
shopt -s nullglob
kept=("$folder"/*.deb)
if [ -e "$folder/complete" ]; then
  # With its lists, apt would download the same packages from the mirror all the same.
  if ((${#kept[@]} == 0)) || apt-get -o "Dir::State::Lists=$(mktemp -d)" install --yes --no-install-recommends "${kept[@]}"; then
    echo "Installed ${#kept[@]} kept packages without a download"
    exit 0
  fi
  echo 'The kept packages do not fit any more. Downloading them again.' >&2
fi
# The Docker images of Debian throw the files away after each installation.
rm -f /etc/apt/apt.conf.d/docker-clean
echo 'APT::Keep-Downloaded-Packages "true";' >/etc/apt/apt.conf.d/99-ci-keep-packages
install -m 644 .github/ci/apt.conf /etc/apt/apt.conf.d/99-ci-slow-mirror
"$@"
mkdir -p "$folder"
find "$folder" -mindepth 1 -delete
kept=("$archives"/*.deb)
if ((${#kept[@]})); then cp "${kept[@]}" "$folder/"; fi
touch "$folder/complete"
chmod -R a+rX "$folder"
