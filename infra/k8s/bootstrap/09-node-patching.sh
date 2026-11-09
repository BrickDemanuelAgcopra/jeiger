#!/usr/bin/env bash
# 09-node-patching.sh — install drained, staggered security patching on this
# k3s server (TASK-232). Run once on each app server, as root:
#
#   sudo ./09-node-patching.sh
#
# What it does:
#
#   · apt stops APPLYING updates by itself: it still refreshes the lists and
#     downloads, but the 2026-11-05 outage was an upgrade applied under live
#     workloads, so applying is now node-patch/jeiger-node-patch.sh's job;
#   · installs that script as /usr/local/sbin/jeiger-node-patch;
#   · a weekly timer on a day of its own per server (SCHEDULE below), so two
#     servers are never patched the same day, and the cluster lock inside the
#     script makes sure of it even if a timer slips;
#   · a boot service that finishes a patch the script started (uncordon, wait for
#     every StatefulSet, release the lock).
#
# Idempotent: re-running rewrites the same files and reloads systemd.
# Undo: `systemctl disable --now jeiger-node-patch.timer jeiger-node-patch-resume.service`
# and restore APT::Periodic::Unattended-Upgrade "1" in 20auto-upgrades.

set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
readonly HERE
log() { printf '==> %s\n' "$*"; }
die() {
  printf 'error: %s\n' "$*" >&2
  exit 1
}

[[ $EUID -eq 0 ]] || die 'run as root (sudo).'
[[ -x /usr/local/bin/k3s && -f /etc/rancher/k3s/k3s.yaml ]] ||
  die 'this is not a k3s server (no /usr/local/bin/k3s or /etc/rancher/k3s/k3s.yaml).'
[[ -x /usr/lib/update-notifier/apt-check ]] ||
  die 'update-notifier-common is missing (/usr/lib/update-notifier/apt-check).'
command -v unattended-upgrade >/dev/null || die 'unattended-upgrades is not installed (01-harden-vps.sh).'

# One weekday per server, 08:00 UTC (03:00 in Toronto, the pilot market's night).
# A server that is not listed refuses to install rather than guessing a day that
# may collide with another's.
node="$(hostname)"
case "$node" in
  jeiger-1) day=Tue ;;
  jeiger-2) day=Wed ;;
  jeiger-3) day=Thu ;;
  *) die "no patch day for ${node}; add it to the SCHEDULE in this script first." ;;
esac
readonly SCHEDULE="${day} *-*-* 08:00:00 UTC"

log 'apt: refresh and download only, never apply by itself'
cat >/etc/apt/apt.conf.d/20auto-upgrades <<'EOF'
// Managed by infra/k8s/bootstrap/01-harden-vps.sh and 09-node-patching.sh.
// Applying is jeiger-node-patch's job (TASK-232): drained, one server at a time.
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Download-Upgradeable-Packages "1";
APT::Periodic::Unattended-Upgrade "0";
APT::Periodic::AutocleanInterval "7";
EOF

log 'installing /usr/local/sbin/jeiger-node-patch'
install -m 0755 "${HERE}/node-patch/jeiger-node-patch.sh" /usr/local/sbin/jeiger-node-patch

cat >/etc/systemd/system/jeiger-node-patch.service <<'EOF'
[Unit]
Description=JEIGER: drained security patching of this server (TASK-232)
After=k3s.service network-online.target
Wants=network-online.target

[Service]
Type=oneshot
ExecStart=/usr/local/sbin/jeiger-node-patch
EOF

cat >/etc/systemd/system/jeiger-node-patch.timer <<EOF
[Unit]
Description=JEIGER: weekly patch slot for $(hostname) (TASK-232)

[Timer]
OnCalendar=${SCHEDULE}
# A missed slot is skipped, never run at boot: the next week's slot is safer than
# a patch that starts while the cluster may still be settling.
Persistent=false

[Install]
WantedBy=timers.target
EOF

cat >/etc/systemd/system/jeiger-node-patch-resume.service <<'EOF'
[Unit]
Description=JEIGER: finish a patch after its reboot (TASK-232)
After=k3s.service network-online.target
Wants=network-online.target
ConditionPathExists=/var/lib/jeiger-node-patch/rebooting

[Service]
Type=oneshot
ExecStart=/usr/local/sbin/jeiger-node-patch --resume
TimeoutStartSec=90min

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable --now jeiger-node-patch.timer >/dev/null
systemctl enable jeiger-node-patch-resume.service >/dev/null
log "next slot: $(systemctl list-timers jeiger-node-patch.timer --no-legend | awk '{print $1, $2, $3, $4}')"
log 'state now:'
/usr/local/sbin/jeiger-node-patch --check || true
