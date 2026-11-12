#!/usr/bin/env bash
# Harden one Contabo VPS before k3s touches it. Run as root, once per host, and
# again whenever this file changes — every step checks its own end state first.
#
#   ADMIN_USER=jeiger \
#   ADMIN_SSH_KEY="ssh-ed25519 AAAA... ops@laptop" \
#   ADMIN_SSH_CIDR=203.0.113.4/32 \
#   PRIVATE_CIDR=10.0.0.0/24 \
#   sudo -E ./01-harden-vps.sh
#
# What it does, in the order it does it:
#
#   1. A non-root sudo user with your key in authorized_keys.
#   2. SSH: keys only, no root login, no keyboard-interactive.
#   3. fail2ban, with an sshd jail.
#   4. unattended-upgrades, without automatic reboots; the kernel settings the
#      workloads need; and no cron job that drops the page cache or trims the
#      disk more often than weekly (4c).
#   5. UFW: 80 and 443 from anywhere, SSH from ADMIN_SSH_CIDR only, and the k3s
#      ports between nodes on the private network. Nothing else.
#
# HOST_MODE=ec2 — the single AWS host (ADR-178 §4, §5; TASK-235):
#
#   HOST_MODE=ec2 sudo -E ./01-harden-vps.sh
#
#   * No UFW (section 5 is skipped, and --ufw-only refuses). The security group
#     is the firewall: 80/443 from anywhere, 6443 for deploy.yml, nothing else.
#     A second, host-side rule set would only be a place for the two to drift.
#     UFW is left as the AMI ships it (inactive); the script warns if it is on.
#   * No SSH work (sections 1–3 are skipped): shell access is Session Manager's
#     ssm-user, port 22 is closed at the security group (q1346), so there is no
#     admin user, sshd drop-in or fail2ban jail to manage, and no CIDR to give.
#     EC2_SSH=1 is the fallback while q1346 is open — 22 opened keys-only in the
#     security group, as q185 decided — and runs sections 1–3 exactly as on
#     Contabo (ADMIN_USER, ADMIN_SSH_KEY, ADMIN_SSH_CIDR needed; PRIVATE_CIDR
#     defaults to the default VPC's 172.31.0.0/16 for fail2ban's ignore list).
#   * Section 4 (apt download-only, kernel settings, 4c) runs unchanged: the
#     2026-11-05 lesson applies harder to one host (ADR-178 §4).
#
# HOST_MODE=contabo (the default) is everything above, unchanged.
#
# ------------------------------------------------------------------------------
# About "UFW: only 80/443 open"
#
# CLAUDE.md says the VPS firewall opens only 80 and 443. Taken literally that
# closes SSH, and a k3s node you cannot reach is a node you cannot operate — the
# first `kubectl` needs the kubeconfig off the host. So SSH is open to
# ADMIN_SSH_CIDR and to nothing else: the rule is "only 80/443 are open *to the
# internet*", which is the constraint the sentence is protecting. PRD §12 records
# the wording question; this script simply refuses to proceed without a CIDR
# rather than quietly opening 22 to the world.
#
# Contabo hosts reachable only through the provider's web console can pass
# ADMIN_SSH_CIDR=0.0.0.0/0 deliberately, and the script says what that costs.
#
# SSH_FROM_ANYWHERE=1 is the production fleet's setting (owner's decision,
# 2026-10-16; hand-added on 2026-10-14): the admin CIDR rule stays, and 22 is
# also opened to anywhere, because the owner reaches the nodes from more than
# one network and a home address changes. What holds it: keys only, no root,
# no passwords, no keyboard-interactive (section 2), fail2ban's sshd jail
# (section 3). The README's firewall section records the decision.
# ------------------------------------------------------------------------------

set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"

UFW_ONLY=0
if [[ ${1-} == '--ufw-only' ]]; then
  # Applies section 5 and nothing else. Used to capture the committed firewall
  # evidence, and useful on a host whose rules have drifted — it does not touch
  # the user, sshd, fail2ban or apt.
  UFW_ONLY=1
  shift
elif [[ -n ${1-} ]]; then
  die "unknown argument: $1 (the only flag is --ufw-only)"
fi

readonly HOST_MODE="${HOST_MODE:-contabo}"
case "$HOST_MODE" in
  contabo)
    MANAGE_SSH=1
    USE_UFW=1
    ;;
  ec2)
    ((UFW_ONLY)) && die 'HOST_MODE=ec2 has no UFW: the security group is the firewall (ADR-178 §5).'
    readonly EC2_SSH="${EC2_SSH:-0}"
    [[ $EC2_SSH == 0 || $EC2_SSH == 1 ]] || die "EC2_SSH must be 0 or 1, not '${EC2_SSH}'."
    [[ ${SSH_FROM_ANYWHERE:-0} == 0 ]] ||
      die 'SSH_FROM_ANYWHERE is a UFW rule; on EC2 port 22 is opened, or not, in the security group.'
    MANAGE_SSH=$EC2_SSH
    USE_UFW=0
    # fail2ban's ignore list (EC2_SSH=1 only): the default VPC's range.
    PRIVATE_CIDR="${PRIVATE_CIDR:-172.31.0.0/16}"
    ;;
  *) die "HOST_MODE must be contabo or ec2, not '${HOST_MODE}'" ;;
esac
readonly MANAGE_SSH USE_UFW

require_root
((MANAGE_SSH || USE_UFW)) && require_env ADMIN_SSH_CIDR PRIVATE_CIDR
((UFW_ONLY)) || require_cmd apt-get systemctl
((UFW_ONLY || !MANAGE_SSH)) || require_cmd sshd
((UFW_ONLY || !MANAGE_SSH)) || require_env ADMIN_USER ADMIN_SSH_KEY

readonly SSH_PORT="${SSH_PORT:-22}"
# k3s's defaults. Changing them here without changing 02-install-k3s.sh's
# --cluster-cidr / --service-cidr gives a cluster whose cross-node pod traffic is
# dropped by the firewall — which presents as random, partial, intermittent
# failures rather than as anything firewall-shaped.
readonly POD_CIDR="${POD_CIDR:-10.42.0.0/16}"
readonly SERVICE_CIDR="${SERVICE_CIDR:-10.43.0.0/16}"

validate_cidr() {
  local name="$1" value="$2"
  [[ $value =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}/[0-9]{1,2}$ ]] ||
    die "\$$name must be a CIDR such as 203.0.113.4/32, not ${value}"
}
# ---------------------------------------------------------------------------
# 4c. No cron job that drops the page cache or trims the disk (PDD §16,
#     TASK-108z)
#
# The provider's image shipped /etc/cron.hourly/free (`echo 1 >
# /proc/sys/vm/drop_caches`) and /etc/cron.hourly/fstrim (`fstrim /`) on all
# three production nodes. This is hygiene: an hourly drop_caches empties the
# page cache under PostgreSQL, Cassandra, OpenSearch, MinIO and etcd every hour,
# so every store reads from disk again, and an hourly fstrim adds I/O the weekly
# timer already covers. Removed on 2026-10-15 while investigating the :17
# etcd/Sentinel stalls (TASK-108z); the stalls persisted without them.
# A weekly trim is what discard-capable disks need, and systemd's fstrim.timer
# already does it; it is not a cron job, so this step never touches it.
#
# Scope: a file in /etc/cron.hourly or /etc/cron.daily (both more often than
# weekly) that writes drop_caches or runs fstrim is MOVED, never deleted, into
# /root/cron-<hourly|daily>-disabled-<date>, so the change can be read back and
# undone. A match anywhere this step cannot judge the schedule of (/etc/cron.d,
# /etc/crontab, a user crontab) stops the script before anything is moved:
# deciding whether that line runs weekly is a person's call, not a regex's.
#
# Top level rather than inside harden_host so that its test can run it against
# a fixture directory: $1 is /etc, $2 the root of the per-user crontabs, $3 the
# directory the moves land under, $4 the date stamp.
# ---------------------------------------------------------------------------
disable_cache_churn_jobs() {
  local etc="$1" spool="$2" dest_root="$3" stamp="$4"
  local pattern='drop_caches|(^|[^[:alnum:]_.-])fstrim([^[:alnum:]_.-]|$)'
  local file period dest name found=0

  # 1. Read only: everything this step will not move.
  local unjudged=()
  for file in "$etc/crontab" "$etc"/cron.d/* "$spool"/*; do
    [[ -f $file ]] || continue
    if grep -Eqs "$pattern" "$file"; then unjudged+=("$file"); fi
  done
  if ((${#unjudged[@]})); then
    die "a drop_caches or fstrim job whose schedule this step cannot judge:
$(printf '  %s\n' "${unjudged[@]}")
Read it, move it out by hand if it runs more often than weekly, then re-run.
Nothing was moved."
  fi

  # 2. The moves.
  for period in hourly daily; do
    for file in "$etc/cron.$period"/*; do
      [[ -f $file ]] || continue
      grep -Eqs "$pattern" "$file" || continue
      dest="$dest_root/cron-$period-disabled-$stamp"
      (umask 077 && mkdir -p "$dest") # 0700: root-only, like /root itself
      name="$(basename "$file")"
      # A job the provider put back after an earlier move keeps both copies.
      [[ -e $dest/$name ]] && name="$name.$(date -u +%H%M%S).$$"
      mv "$file" "$dest/$name"
      log "moved $file -> $dest/$name"
      found=1
    done
  done
  ((found)) || skip 'no cron job drops the page cache or trims the disk'
}

if ((MANAGE_SSH || USE_UFW)); then
  validate_cidr ADMIN_SSH_CIDR "$ADMIN_SSH_CIDR"
  validate_cidr PRIVATE_CIDR "$PRIVATE_CIDR"
fi
validate_cidr POD_CIDR "$POD_CIDR"
validate_cidr SERVICE_CIDR "$SERVICE_CIDR"

readonly SSH_FROM_ANYWHERE="${SSH_FROM_ANYWHERE:-0}"
[[ $SSH_FROM_ANYWHERE == 0 || $SSH_FROM_ANYWHERE == 1 ]] ||
  die "SSH_FROM_ANYWHERE must be 0 or 1, not '${SSH_FROM_ANYWHERE}'."
if [[ $SSH_FROM_ANYWHERE == 1 ]]; then
  confirm_destructive "SSH_FROM_ANYWHERE=1 opens SSH (${SSH_PORT}/tcp) to the whole internet, beside the
ADMIN_SSH_CIDR rule. Keys only and fail2ban still hold; this is the owner's recorded exception
to CLAUDE.md's \"only 80/443 open\" (bootstrap README, firewall section)."
fi

if [[ ${ADMIN_SSH_CIDR-} == '0.0.0.0/0' ]]; then
  confirm_destructive "ADMIN_SSH_CIDR=0.0.0.0/0 opens SSH to the whole internet.
Password authentication will still be off and fail2ban will still be running, but
this is a deliberate exception to CLAUDE.md's \"only 80/443 open\"."
fi

# Sections 1 to 4 are a function so that --ufw-only can skip them: the firewall
# is the part that gets re-applied on its own, and re-running the user, sshd and
# apt work to capture a firewall status would be both slow and wrong.
#
# Sections 1 and 2 are their own function, harden_ssh, called by harden_host only
# when this host is reached over SSH (always on Contabo; on EC2 only with
# EC2_SSH=1, see the header).
harden_ssh() {
  # ---------------------------------------------------------------------------
  # 1. The non-root user
  # ---------------------------------------------------------------------------
  log "user ${ADMIN_USER}"
  if id -u "$ADMIN_USER" >/dev/null 2>&1; then
    skip "user ${ADMIN_USER} exists"
  else
    adduser --disabled-password --gecos '' "$ADMIN_USER"
  fi

  # A locked password, not an empty one: an empty password field means "no password
  # required" to some PAM stacks, which is the opposite of the intent.
  passwd --lock "$ADMIN_USER" >/dev/null

  for group in sudo adm; do
    if id -nG "$ADMIN_USER" | tr ' ' '\n' | grep -qx "$group"; then
      skip "${ADMIN_USER} is already in ${group}"
    else
      usermod --append --groups "$group" "$ADMIN_USER"
    fi
  done

  # Passwordless sudo, because the account has no password to type. The validation
  # matters: a malformed sudoers file locks every sudo out of the host, so it is
  # written to a temporary file, checked with visudo -c, and only then moved in.
  readonly SUDOERS="/etc/sudoers.d/90-jeiger-${ADMIN_USER}"
  printf '%s ALL=(ALL) NOPASSWD:ALL\n' "$ADMIN_USER" >"${SUDOERS}.new"
  chmod 0440 "${SUDOERS}.new"
  if visudo -c -f "${SUDOERS}.new" >/dev/null; then
    if [[ -f $SUDOERS ]] && cmp -s "${SUDOERS}.new" "$SUDOERS"; then
      rm -f "${SUDOERS}.new"
      skip 'sudoers entry unchanged'
    else
      mv "${SUDOERS}.new" "$SUDOERS"
      log 'sudoers entry written'
    fi
  else
    rm -f "${SUDOERS}.new"
    die 'the generated sudoers entry did not validate; nothing was changed.'
  fi

  readonly HOME_DIR="/home/${ADMIN_USER}"
  install -d -m 0700 -o "$ADMIN_USER" -g "$ADMIN_USER" "${HOME_DIR}/.ssh"
  readonly AUTH_KEYS="${HOME_DIR}/.ssh/authorized_keys"
  touch "$AUTH_KEYS"
  if grep -qxF "$ADMIN_SSH_KEY" "$AUTH_KEYS"; then
    skip 'the key is already authorised'
  else
    printf '%s\n' "$ADMIN_SSH_KEY" >>"$AUTH_KEYS"
    log 'key added to authorized_keys'
  fi
  chmod 0600 "$AUTH_KEYS"
  chown "${ADMIN_USER}:${ADMIN_USER}" "$AUTH_KEYS"

  # ---------------------------------------------------------------------------
  # 2. SSH
  #
  # The order here is the whole safety argument: the key is in place above BEFORE
  # password authentication is turned off, and the config is validated with
  # `sshd -t` before anything is reloaded. Getting either backwards locks the
  # operator out of a machine whose only other door is the provider's console.
  # ---------------------------------------------------------------------------
  log 'sshd'
  install -d -m 0755 /etc/ssh/sshd_config.d
  readonly SSHD_DROPIN='/etc/ssh/sshd_config.d/10-jeiger.conf'

  cat >"${SSHD_DROPIN}.new" <<EOF
# Managed by infra/k8s/bootstrap/01-harden-vps.sh. Edits here are overwritten.
Port ${SSH_PORT}
PermitRootLogin no
PasswordAuthentication no
KbdInteractiveAuthentication no
ChallengeResponseAuthentication no
PermitEmptyPasswords no
PubkeyAuthentication yes
AuthenticationMethods publickey
# Only this account. A new operator is a new key in its authorized_keys, which is
# one reviewable change, rather than a new account nobody remembers creating.
AllowUsers ${ADMIN_USER}
MaxAuthTries 3
MaxSessions 10
LoginGraceTime 20
X11Forwarding no
AllowAgentForwarding no
AllowTcpForwarding yes
ClientAliveInterval 300
ClientAliveCountMax 2
EOF
  chmod 0600 "${SSHD_DROPIN}.new"

  if [[ ! -s $AUTH_KEYS ]]; then
    rm -f "${SSHD_DROPIN}.new"
    die "${AUTH_KEYS} is empty, so disabling password authentication would lock
everyone out. Nothing was changed."
  fi

  if [[ -f $SSHD_DROPIN ]] && cmp -s "${SSHD_DROPIN}.new" "$SSHD_DROPIN"; then
    rm -f "${SSHD_DROPIN}.new"
    skip 'sshd drop-in unchanged'
  else
    mv "${SSHD_DROPIN}.new" "$SSHD_DROPIN"
    if sshd -t; then
      systemctl reload ssh 2>/dev/null || systemctl reload sshd
      log "sshd reloaded — keys only, root login off, ${ADMIN_USER} only"
    else
      rm -f "$SSHD_DROPIN"
      die 'sshd rejected the generated config; it has been removed and sshd left alone.'
    fi
  fi
}

harden_host() {
  if ((MANAGE_SSH)); then
    harden_ssh
  else
    skip 'sections 1-3 (admin user, sshd, fail2ban): HOST_MODE=ec2, Session Manager, port 22 closed (q1346)'
  fi

  # ---------------------------------------------------------------------------
  # 3 & 4. fail2ban and unattended-upgrades
  # ---------------------------------------------------------------------------
  local packages=(unattended-upgrades apt-listchanges)
  if ((MANAGE_SSH)); then packages=(fail2ban "${packages[@]}"); fi
  if ((USE_UFW)); then packages=(ufw "${packages[@]}"); fi
  log "packages: ${packages[*]}"
  export DEBIAN_FRONTEND=noninteractive
  missing=()
  for pkg in "${packages[@]}"; do
    dpkg-query --show --showformat='${db:Status-Status}' "$pkg" 2>/dev/null |
      grep -qx installed || missing+=("$pkg")
  done
  if ((${#missing[@]})); then
    apt-get update -qq
    apt-get install -y -qq --no-install-recommends "${missing[@]}"
  else
    skip 'all present'
  fi

  if ((MANAGE_SSH)); then
    readonly F2B_JAIL='/etc/fail2ban/jail.d/10-jeiger-sshd.local'
    cat >"${F2B_JAIL}.new" <<EOF
# Managed by infra/k8s/bootstrap/01-harden-vps.sh.
[DEFAULT]
# Never ban the private network: a jail that bans a peer node partitions the
# cluster, and etcd losing quorum to fail2ban is a very long debugging session.
ignoreip = 127.0.0.1/8 ::1 ${PRIVATE_CIDR} ${ADMIN_SSH_CIDR}
backend = systemd

[sshd]
enabled = true
port = ${SSH_PORT}
maxretry = 4
findtime = 10m
bantime = 1h
# Each repeat ban is longer than the last, so a persistent source stops being
# worth anybody's attention.
bantime.increment = true
bantime.factor = 2
bantime.maxtime = 1w
EOF
    if [[ -f $F2B_JAIL ]] && cmp -s "${F2B_JAIL}.new" "$F2B_JAIL"; then
      rm -f "${F2B_JAIL}.new"
      skip 'fail2ban jail unchanged'
    else
      mv "${F2B_JAIL}.new" "$F2B_JAIL"
      systemctl enable --now fail2ban >/dev/null
      systemctl restart fail2ban
      log 'fail2ban jail written and service restarted'
    fi
  fi

  readonly UU_CONF='/etc/apt/apt.conf.d/52jeiger-unattended-upgrades'
  cat >"${UU_CONF}.new" <<'EOF'
// Managed by infra/k8s/bootstrap/01-harden-vps.sh.
Unattended-Upgrade::Origins-Pattern {
  "origin=Debian,codename=${distro_codename},label=Debian-Security";
  "origin=Debian,codename=${distro_codename}-security,label=Debian-Security";
  "origin=Ubuntu,archive=${distro_codename}-security";
};
Unattended-Upgrade::Remove-Unused-Kernel-Packages "true";
Unattended-Upgrade::Remove-Unused-Dependencies "true";
// Deliberately false. A node that reboots itself evicts its pods without being
// drained first, and on a three-server cluster two of those at once lose etcd
// quorum. Kernel reboots are `kubectl drain` then reboot, one node at a time —
// which is also why Unattended-Upgrade::Automatic-Reboot-Time is not set: it
// would have no effect and would imply the opposite policy.
Unattended-Upgrade::Automatic-Reboot "false";
Unattended-Upgrade::MinimalSteps "true";
// k3s is pinned in versions.env and installed from a verified script, not from
// apt, so nothing here can move the Kubernetes version under the cluster.
EOF
  # Refresh and download, never apply (TASK-232). On 2026-11-05 an upgrade
  # applied under live workloads re-executed systemd on jeiger-1 and left it
  # half-alive for four days. Applying is 09-node-patching.sh's timer now:
  # drained, one server at a time, behind a cluster lock. The text is the same
  # file 09-node-patching.sh writes, so either script leaves it identical.
  cat >"${UU_CONF}.auto" <<'EOF'
// Managed by infra/k8s/bootstrap/01-harden-vps.sh and 09-node-patching.sh.
// Applying is jeiger-node-patch's job (TASK-232): drained, one server at a time.
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Download-Upgradeable-Packages "1";
APT::Periodic::Unattended-Upgrade "0";
APT::Periodic::AutocleanInterval "7";
EOF

  if [[ -f $UU_CONF ]] && cmp -s "${UU_CONF}.new" "$UU_CONF" &&
    cmp -s "${UU_CONF}.auto" /etc/apt/apt.conf.d/20auto-upgrades; then
    rm -f "${UU_CONF}.new" "${UU_CONF}.auto"
    skip 'unattended-upgrades unchanged'
  else
    mv "${UU_CONF}.new" "$UU_CONF"
    mv "${UU_CONF}.auto" /etc/apt/apt.conf.d/20auto-upgrades
    systemctl enable --now unattended-upgrades >/dev/null
    log 'unattended-upgrades configured: security only, download only (09-node-patching.sh applies)'
  fi


  # ---------------------------------------------------------------------------
  # 4b. Kernel settings the workloads need
  # ---------------------------------------------------------------------------
  # `vm.max_map_count` is here rather than in a pod spec because a pod cannot
  # set it. OpenSearch memory-maps every Lucene segment and refuses to start
  # below 262144; the two ways a Helm chart offers to raise it are an unsafe
  # sysctl in the pod's securityContext and a privileged initContainer, and the
  # `restricted` Pod Security Standard the data namespaces enforce rejects both.
  # So it is a host setting, and a node added to the fleet later needs it too —
  # which is why infra/k8s/data/01-install-operators.sh ASSERTS it with a Job
  # before deploying anything, rather than assuming this script ran.
  #
  # The default is 65530 on most kernels, and the symptom of leaving it there is
  # three pods that start, log "max virtual memory areas vm.max_map_count
  # [65530] is too low" and exit — which reads like an OpenSearch bug.
  log 'kernel settings'
  readonly SYSCTL_CONF=/etc/sysctl.d/99-jeiger.conf
  cat >"${SYSCTL_CONF}.new" <<'EOF'
# Managed by infra/k8s/bootstrap/01-harden-vps.sh.
#
# OpenSearch (infra/k8s/data) refuses to start below 262144. A pod under the
# `restricted` Pod Security Standard cannot set this itself.
vm.max_map_count=262144

# Every pod's kubelet, containerd and app watchers take inotify instances; the
# Ubuntu default of 128 per user ran out on the one EC2 host (TASK-235,
# 2026-11-12): Session Manager died with "too many open files" and the
# kube-prometheus-stack install timed out.
fs.inotify.max_user_instances=8192
fs.inotify.max_user_watches=524288
EOF
  if [[ -f $SYSCTL_CONF ]] && cmp -s "${SYSCTL_CONF}.new" "$SYSCTL_CONF"; then
    rm -f "${SYSCTL_CONF}.new"
    skip 'sysctl settings unchanged'
  else
    mv "${SYSCTL_CONF}.new" "$SYSCTL_CONF"
    sysctl --system >/dev/null
    log "vm.max_map_count = $(sysctl -n vm.max_map_count), fs.inotify.max_user_instances = $(sysctl -n fs.inotify.max_user_instances)"
  fi

  log 'cron jobs that drop the page cache or trim the disk (4c)'
  disable_cache_churn_jobs /etc /var/spool/cron/crontabs /root "$(date -u +%Y%m%d)"
}

# ---------------------------------------------------------------------------
# 5. UFW
#
# Default deny inbound, allow outbound. Then, and only then, the things that are
# allowed in. `ufw allow` is itself idempotent — a repeat prints "Skipping adding
# existing rule" — so this section needs no state checks of its own.
#
# A function, and reachable on its own with --ufw-only, for one reason: the rule
# set is the thing CLAUDE.md constrains, and evidence/ufw-status.redacted.txt is
# produced by running *this* code rather than by somebody retyping the rules into a
# text file. A transcription drifts; a captured run cannot.
# ---------------------------------------------------------------------------
configure_ufw() {
  log 'ufw'
  ufw --force reset >/dev/null
  ufw default deny incoming >/dev/null
  ufw default allow outgoing >/dev/null
  ufw default deny routed >/dev/null

  # (a) The public edge. These two, from anywhere, are the whole public surface:
  #     the ingress controller's DaemonSet binds them on every node.
  ufw allow 80/tcp comment 'ingress http' >/dev/null
  ufw allow 443/tcp comment 'ingress https' >/dev/null

  # (b) SSH, from the administrator's network only. See the header.
  ufw allow from "$ADMIN_SSH_CIDR" to any port "$SSH_PORT" proto tcp \
    comment 'ssh (admin cidr only)' >/dev/null
  #     And from anywhere, on the production fleet (SSH_FROM_ANYWHERE=1, header).
  if [[ $SSH_FROM_ANYWHERE == 1 ]]; then
    ufw allow "${SSH_PORT}/tcp" comment 'ssh (anywhere, keys only)' >/dev/null
  fi

  # (c) The k3s control plane and node-to-node traffic, on the private network
  #     only. Each of these is a port that must NOT be reachable from the internet:
  #     6443 is the API server, 10250 is the kubelet (which can exec into any pod
  #     on the node), and 2379-2380 is etcd, which holds every Secret in the
  #     cluster in plain form to anyone who can read it.
  ufw allow from "$PRIVATE_CIDR" to any port 6443 proto tcp \
    comment 'k3s apiserver (nodes)' >/dev/null
  ufw allow from "$PRIVATE_CIDR" to any port 10250 proto tcp \
    comment 'kubelet metrics (nodes)' >/dev/null
  ufw allow from "$PRIVATE_CIDR" to any port 8472 proto udp \
    comment 'flannel vxlan (nodes)' >/dev/null
  ufw allow from "$PRIVATE_CIDR" to any port 2379:2380 proto tcp \
    comment 'embedded etcd (servers)' >/dev/null

  # (c2) The two metrics endpoints Prometheus scrapes on the node's private
  #      address (TASK-108z): node-exporter (hostNetwork, :9100) and embedded
  #      etcd's metrics listener (08-etcd-metrics.sh, :2381, plain HTTP, metrics
  #      and /health only). (d)'s pod-CIDR rule does NOT cover them: a pod's
  #      packet to another node's IP leaves through flannel's
  #      `-s 10.42.0.0/16 ! -d 224.0.0.0/4 -j MASQUERADE`, so it arrives from the
  #      scraping node's PRIVATE address. Without these, Prometheus reaches only
  #      its own node, and the UFW log says so: `[UFW BLOCK] SRC=<node> DPT=9100`.
  ufw allow from "$PRIVATE_CIDR" to any port 9100 proto tcp \
    comment 'node-exporter (prometheus, masqueraded)' >/dev/null
  ufw allow from "$PRIVATE_CIDR" to any port 2381 proto tcp \
    comment 'etcd metrics (prometheus, masqueraded)' >/dev/null

  # (d) Pod and Service CIDRs. Flannel encapsulates pod traffic into (c)'s VXLAN,
  #     but the node's own path to a Service IP and the host-network components
  #     talk to these ranges directly, and without these rules a node answers its
  #     own cluster intermittently.
  ufw allow from "$POD_CIDR" comment 'k3s pod cidr' >/dev/null
  ufw allow from "$SERVICE_CIDR" comment 'k3s service cidr' >/dev/null

  ufw logging low >/dev/null
  ufw --force enable >/dev/null

  log 'ufw status:'
  ufw status verbose
}

if ((UFW_ONLY)); then
  require_cmd ufw
  configure_ufw
  exit 0
fi

harden_host

if ((!USE_UFW)); then
  # HOST_MODE=ec2: the security group is the firewall. An active UFW with its
  # default deny would drop 80/443 behind it, so say so rather than change it.
  if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q '^Status: active'; then
    warn 'UFW is ACTIVE. HOST_MODE=ec2 expects it inactive (the security group is the
firewall, ADR-178 §5). Check `ufw status verbose`, then `ufw disable` if nothing needs it.'
  else
    skip 'UFW: inactive or absent; the security group is the firewall (ADR-178 §5)'
  fi
  if ((MANAGE_SSH)); then
    cat <<EOF

$(printf '%s' "$C_GREEN")Hardened (EC2, EC2_SSH=1).$(printf '%s' "$C_OFF") Port 22 must be opened in the security group by
hand (q185 fallback). Check from your own machine before closing Session Manager:

  ssh -p ${SSH_PORT} ${ADMIN_USER}@<this host>      # must work
  ssh -p ${SSH_PORT} root@<this host>               # must be refused

Then 02-install-k3s.sh with K3S_ROLE=server-single.
EOF
  else
    cat <<EOF

$(printf '%s' "$C_GREEN")Hardened (EC2).$(printf '%s' "$C_OFF") No SSH and no UFW were configured: Session Manager is the
shell, the security group the firewall. Then 02-install-k3s.sh with
K3S_ROLE=server-single.
EOF
  fi
  exit 0
fi

configure_ufw

cat <<EOF

$(printf '%s' "$C_GREEN")Hardened.$(printf '%s' "$C_OFF") Verify from your own machine, in this order, and do not
close your current session until the first one succeeds:

  ssh -p ${SSH_PORT} ${ADMIN_USER}@<this host>      # must work
  ssh -p ${SSH_PORT} root@<this host>               # must be refused
  ssh -o PreferredAuthentications=password -p ${SSH_PORT} ${ADMIN_USER}@<host>
                                                    # must be refused

Then 02-install-k3s.sh. The redacted form of the status above belongs in
evidence/ufw-status.redacted.txt — see README.md, "Evidence".
EOF
