#!/bin/bash
# Disk guard of the VPS — the production database lives on this disk: when it is
# full, PostgreSQL stops (PANIC « No space left on device ») and nobody can log in
# (outage of 2026-12-21: 14 Go of Chromium temp profiles left in the snap's /tmp).
# Every 15 minutes:
#   1. always: removes Chromium leftovers older than 1 day (snap private /tmp,
#      our temp profiles, test profiles) — never the persistent profiles
#      (chromium/, chromium-headless/, impulsemotion-browser/: data@ session, Mon Chrome);
#   2. from 80 %: npm cache, apt cache, system logs above 300 Mo;
#   3. from 85 %: Slack alert through the n8n alert webhook (once per 6 h; every hour from 95 %).
# Install: cp deploy/impulsemotion-disk-guard.{service,timer} /etc/systemd/system/ && systemctl daemon-reload && systemctl enable --now impulsemotion-disk-guard.timer
# By hand: systemctl start impulsemotion-disk-guard.service · journalctl -u impulsemotion-disk-guard.service -n 50
set -uo pipefail

CLEAN_PCT=${DISK_GUARD_CLEAN_PCT:-80}
WARN_PCT=${DISK_GUARD_WARN_PCT:-85}
CRIT_PCT=${DISK_GUARD_CRIT_PCT:-95}
STATE_DIR=/var/lib/impulsemotion-disk-guard
SNAP_TMP=/tmp/snap-private-tmp/snap.chromium/tmp
SNAP_COMMON=/root/snap/chromium/common

usage() { df --output=pcent / | tail -1 | tr -dc '0-9'; }
freed_before=$(df --output=avail -B1M / | tail -1 | tr -dc '0-9')

# 1. Chromium leftovers (older than 1 day).
if [ -d "$SNAP_TMP" ]; then
  find "$SNAP_TMP" -mindepth 1 -maxdepth 1 ! -name '.X11-unix' ! -name '.snap' -mmin +1440 -exec rm -rf {} + 2>/dev/null
fi
[ -d "$SNAP_COMMON/impulsemotion-tmp" ] && find "$SNAP_COMMON/impulsemotion-tmp" -mindepth 1 -maxdepth 1 -mmin +1440 -exec rm -rf {} + 2>/dev/null
find "$SNAP_COMMON" -mindepth 1 -maxdepth 1 -type d \( -name 'mon-chrome-e2e-*' -o -name 'tracking-scan-test*' \) -mmin +2880 -exec rm -rf {} + 2>/dev/null
find /tmp -maxdepth 1 \( -name 'puppeteer_dev_chrome_profile-*' -o -name '.org.chromium.Chromium.*' \) -mmin +1440 -exec rm -rf {} + 2>/dev/null

# 2. Caches, when the disk is getting full.
pct=$(usage)
if [ "$pct" -ge "$CLEAN_PCT" ]; then
  rm -rf /root/.npm/_cacache /root/.npm/_npx 2>/dev/null
  apt-get clean 2>/dev/null
  journalctl --vacuum-size=300M >/dev/null 2>&1
  pct=$(usage)
fi
freed_after=$(df --output=avail -B1M / | tail -1 | tr -dc '0-9')
echo "[disk-guard] disque ${pct} % · libéré $(( freed_after - freed_before )) Mo · libre ${freed_after} Mo"

# 3. Slack alert.
[ "$pct" -ge "$WARN_PCT" ] || exit 0
mkdir -p "$STATE_DIR" 2>/dev/null
stamp="$STATE_DIR/last-alert"
every=$(( pct >= CRIT_PCT ? 60 : 360 ))
if [ -f "$stamp" ] && [ -n "$(find "$stamp" -mmin -"$every" 2>/dev/null)" ]; then exit 0; fi
set -a; . /etc/impulsemotion-relay.env 2>/dev/null; set +a
if [ -z "${N8N_ALERT_WEBHOOK_URL:-}" ] || [ -z "${RELAY_ALERT_SLACK_CHANNEL:-}" ]; then echo "[disk-guard] alerte impossible : webhook n8n non configuré"; exit 1; fi
top=$(du -xh / --max-depth=3 2>/dev/null | sort -h | tail -6 | head -5 | awk '{print $2" "$1}' | paste -sd ',' | sed 's/,/, /g')
python3 - "$pct" "$WARN_PCT" "$CRIT_PCT" "$freed_after" "$top" <<'PY' && touch "$stamp"
import json, os, sys, time, urllib.request
pct, warn, crit, free_mb, top = int(sys.argv[1]), int(sys.argv[2]), int(sys.argv[3]), int(sys.argv[4]), sys.argv[5]
app = (os.environ.get("APP_URL") or "https://impulsemotion.ai").rstrip("/")
level = "URGENT — " if pct >= crit else ""
msg = (f"{level}Disque du VPS plein à {pct} % ({free_mb / 1024:.1f} Go libres). La base de prod est sur ce disque : "
       f"à 100 %, plus personne ne peut se connecter. Le nettoyage automatique n'a pas suffi. Plus gros dossiers : {top}.")
payload = {
  "version": 1,
  "event": {"id": f"disk-{int(time.time())}", "triggeredAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "metric": "disk_usage_pct", "condition": "above", "threshold": warn, "value": pct, "window": "now",
            "message": msg, "accountId": "vps", "accountLabel": "Serveur VPS (base de prod + relay)", "platform": "system",
            "entityLevel": None, "entityName": None},
  "rule": {"id": "disk", "ownerEmail": None, "ownerName": None, "label": "Disque du serveur", "mode": "system"},
  "notify": {"slackChannel": os.environ["RELAY_ALERT_SLACK_CHANNEL"], "emails": []},
  "links": {"alerts": f"{app}/admin/usage", "event": f"{app}/admin/usage"},
}
headers = {"Content-Type": "application/json"}
if os.environ.get("N8N_ALERT_WEBHOOK_SECRET"): headers["X-Alert-Secret"] = os.environ["N8N_ALERT_WEBHOOK_SECRET"]
req = urllib.request.Request(os.environ["N8N_ALERT_WEBHOOK_URL"], data=json.dumps(payload).encode(), headers=headers, method="POST")
with urllib.request.urlopen(req, timeout=15) as r: print("[disk-guard] alerte Slack envoyée", r.status)
PY
