#!/usr/bin/env bash
# Stops the testbed. ./down.sh --volumes also deletes its data, so the next ./up.sh starts clean.
cd "$(dirname "$0")"
docker compose --profile jenkins down "$@"
