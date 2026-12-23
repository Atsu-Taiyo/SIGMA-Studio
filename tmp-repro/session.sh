#!/bin/bash
# Runs "$@" in a new D-Bus session with an empty, unlocked keyring.
set -euo pipefail
base="$(mktemp -d)"; mkdir -m 700 "$base/run" "$base/data"
export XDG_DATA_HOME="$base/data" XDG_RUNTIME_DIR="$base/run" XDG_CURRENT_DESKTOP=GNOME
exec dbus-run-session -- bash -euo pipefail -c '
  printf "%s" "sigma-ci-fixture" | gnome-keyring-daemon --daemonize --components=secrets --unlock >/dev/null
  "$@"' _ "$@"
