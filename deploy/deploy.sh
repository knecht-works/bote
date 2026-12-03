#!/bin/bash
# Deploy bote: sync the repo to the VM, then rebuild and restart only the bote
# service (caddy keeps running). Run this from the Mac whenever you want to
# push a change live.
set -euo pipefail
cd "$(dirname "$0")/.."

VM=bote-vm

rsync -az --delete \
  --exclude .git --exclude node_modules --exclude data --exclude .env \
  . "$VM:bote/"
ssh "$VM" 'cd bote && docker compose -f deploy/compose.yaml up -d --build bote'
