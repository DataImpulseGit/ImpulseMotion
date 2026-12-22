#!/bin/sh
# Calls /api/cron/gonogo-notify. The secret goes through stdin, never on the command line.
set -eu
: "${CRON_SECRET:?CRON_SECRET manquant}"
printf 'header = "Authorization: Bearer %s"\n' "$CRON_SECRET" |
  curl --config - -fsS --max-time 130 "${APP_URL:-https://impulsemotion.ai}/api/cron/gonogo-notify"
echo
