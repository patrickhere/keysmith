#!/usr/bin/env bash
set -euo pipefail

export XDG_DATA_HOME
XDG_DATA_HOME=$(mktemp -d)
trap 'rm -r "$XDG_DATA_HOME"' EXIT
printf 'fixture keyring\n' | gnome-keyring-daemon --unlock --components=secrets
bun test/e2e/keysmith.e2e.ts
