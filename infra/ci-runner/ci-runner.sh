#!/usr/bin/env bash
# The jeiger-ci box (TASK-148): a self-hosted GitHub Actions runner host for
# ci.yml, and nothing else. Run as root, from this directory, on Ubuntu 24.04.
# Every step checks its own end state first, so any subcommand can be re-run.
#
#   ADMIN_SSH_KEYS="$(cat keys.pub)" ./ci-runner.sh host
#       admin user + keys, fail2ban, unattended-upgrades, UFW (22 only),
#       Docker Engine, the `runner` user, the runner image, the instances'
#       systemd units. Leaves sshd alone — see lock-ssh.
#   ADMIN_SSH_KEYS="..." ./ci-runner.sh keys
#       only the admin user and its authorized_keys (adds, never removes)
#   ./ci-runner.sh lock-ssh
#       sshd: keys only, no root, no passwords, only the admin user. Run it
#       once every person's key is in and a key login has been seen to work.
#   ./ci-runner.sh register  <<<"$TOKEN"
#       registers every instance that is not registered yet, with the token
#       on stdin (repo Settings > Actions > Runners > New self-hosted runner;
#       it lasts an hour). The token is never written anywhere: it goes from
#       stdin to the registering container's environment, which the runner
#       clears after reading it. What stays is each runner's own credential,
#       mode 600 under /srv/ci-runner/<n>.
#   ./ci-runner.sh status
#       read-only: instances, memory, firewall, fail2ban
#
# Environment: ADMIN_USER (brick), CI_HOSTNAME (jeiger-ci; also the runners' name
# prefix, so a second box is jeiger-ci-b), RUNNERS (computed from RAM), INSTANCE_MEMORY_GIB
# (10), HOST_RESERVE_GIB (6), REPO_URL (this repository).
#
# What this box must never hold: production secrets, a kubeconfig, an OIDC
# trust, or a route to jeiger-1 or the cluster. Nothing here creates one, and
# ci.yml's jobs have none to hand it (README, "What the box is not").
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
readonly HERE
# shellcheck source=versions.env
source "$HERE/versions.env"

readonly ADMIN_USER="${ADMIN_USER:-brick}"
# Unset, a box already named jeiger-ci or jeiger-ci-<x> keeps its name, so a
# re-run on the second box without CI_HOSTNAME neither renames it nor
# registers its runners under the first box's names. Letters only: a
# runner is <hostname>-<n>.
current_host="$(hostnamectl --static 2>/dev/null || true)"
[[ $current_host =~ ^jeiger-ci(-[a-z]+)?$ ]] || current_host=jeiger-ci
readonly CI_HOSTNAME="${CI_HOSTNAME:-$current_host}"
readonly REPO_URL="${REPO_URL:-https://github.com/BrickDemanuelAgcopra/jeiger}"
readonly INSTANCE_MEMORY_GIB="${INSTANCE_MEMORY_GIB:-10}"
readonly HOST_RESERVE_GIB="${HOST_RESERVE_GIB:-6}"
readonly RUNNER_UID=2000
readonly RUNNER_IMAGE="jeiger-ci-runner:${RUNNER_VERSION}"
readonly CONF_DIR=/etc/ci-runner
readonly REGISTRY_MIRROR_ENV=/etc/ci-runner/registry-mirror.env
readonly TURBO_CACHE_ENV=/etc/ci-runner/turbo-cache.env TURBO_CACHE_PORT=3300
readonly WG_ENV=/etc/ci-runner/wireguard.env WG_PORT=51820
readonly TURBO_CACHE_DIR=/srv/turbo-cache
readonly LIBEXEC=/usr/local/libexec/ci-runner
readonly STATE=/srv/ci-runner

log() { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
skip() { printf '    \033[2m%s\033[0m\n' "$*"; }
die() {
  printf '\033[1;31mxx\033[0m %s\n' "$*" >&2
  exit 1
}

[[ $(id -u) == 0 ]] || die 'run as root'
# shellcheck source=/dev/null
[[ $(. /etc/os-release && echo "$ID $VERSION_ID") == 'ubuntu 24.04' ]] || die 'Ubuntu 24.04 only'

# Writes $1 from stdin only when the content differs; returns 0 if it changed.
write_if_changed() {
  local dest="$1" mode="$2" tmp
  tmp="$(mktemp)"
  cat >"$tmp"
  if [[ -f $dest ]] && cmp -s "$tmp" "$dest"; then
    rm -f "$tmp"
    return 1
  fi
  install -m "$mode" "$tmp" "$dest"
  rm -f "$tmp"
  return 0
}

instance_count() {
  if [[ -n ${RUNNERS-} ]]; then
    [[ $RUNNERS =~ ^[1-9][0-9]*$ ]] || die "RUNNERS must be a positive integer, not '${RUNNERS}'"
    echo "$RUNNERS"
    return
  fi
  local mem_kib n
  mem_kib="$(awk '/^MemTotal:/{print $2}' /proc/meminfo)"
  n=$(((mem_kib / 1024 / 1024 - HOST_RESERVE_GIB) / INSTANCE_MEMORY_GIB))
  ((n >= 1)) || die "not enough memory for one ${INSTANCE_MEMORY_GIB} GiB instance"
  echo "$n"
}

# ---------------------------------------------------------------------------
# keys: the admin user
# ---------------------------------------------------------------------------
admin_user() {
  [[ -n ${ADMIN_SSH_KEYS-} ]] || die 'ADMIN_SSH_KEYS is empty: give at least one public key'
  log "admin user ${ADMIN_USER}"
  if id -u "$ADMIN_USER" >/dev/null 2>&1; then
    skip "${ADMIN_USER} exists"
  else
    adduser --disabled-password --gecos '' "$ADMIN_USER" >/dev/null
  fi
  # Locked, not empty: an empty password means "none needed" to some PAM stacks.
  passwd --lock "$ADMIN_USER" >/dev/null
  usermod --append --groups sudo,adm "$ADMIN_USER"

  local sudoers="/etc/sudoers.d/90-ci-${ADMIN_USER}" tmp
  tmp="$(mktemp)"
  printf '%s ALL=(ALL) NOPASSWD:ALL\n' "$ADMIN_USER" >"$tmp"
  visudo -c -f "$tmp" >/dev/null || die 'generated sudoers entry did not validate; nothing changed'
  if write_if_changed "$sudoers" 0440 <"$tmp"; then log 'sudoers entry written'; else skip 'sudoers unchanged'; fi
  rm -f "$tmp"

  local home="/home/${ADMIN_USER}" keys key
  keys="${home}/.ssh/authorized_keys"
  install -d -m 0700 -o "$ADMIN_USER" -g "$ADMIN_USER" "${home}/.ssh"
  touch "$keys"
  while IFS= read -r key; do
    [[ -n $key ]] || continue
    [[ $key =~ ^(ssh-ed25519|ecdsa-sha2-nistp[0-9]+|ssh-rsa|sk-ssh-ed25519@openssh.com)\ [A-Za-z0-9+/=]+ ]] ||
      die "not a public key line: ${key:0:40}…"
    if grep -qxF "$key" "$keys"; then
      skip "key present: ${key##* }"
    else
      printf '%s\n' "$key" >>"$keys"
      log "key added: ${key##* }"
    fi
  done <<<"$ADMIN_SSH_KEYS"
  chmod 0600 "$keys"
  chown "${ADMIN_USER}:${ADMIN_USER}" "$keys"
}

# ---------------------------------------------------------------------------
# host
# ---------------------------------------------------------------------------
hostname_setup() {
  log "hostname ${CI_HOSTNAME}"
  if [[ $(hostnamectl --static) == "$CI_HOSTNAME" ]]; then
    skip 'unchanged'
  else
    local old
    old="$(hostnamectl --static)"
    hostnamectl set-hostname "$CI_HOSTNAME"
    sed -i -E "s/\\b${old}\\b/${CI_HOSTNAME}/g" /etc/hosts
    log "renamed from ${old}"
  fi
  grep -qw "$CI_HOSTNAME" /etc/hosts || printf '127.0.1.1 %s\n' "$CI_HOSTNAME" >>/etc/hosts
  # Contabo's image runs cloud-init, which would set the provider's name back.
  install -d -m 0755 /etc/cloud/cloud.cfg.d
  write_if_changed /etc/cloud/cloud.cfg.d/99-ci-hostname.cfg 0644 <<<'preserve_hostname: true' || true
}

packages() {
  log 'packages'
  export DEBIAN_FRONTEND=noninteractive
  local missing=() pkg
  for pkg in ufw fail2ban python3-systemd unattended-upgrades apt-listchanges ca-certificates curl gnupg jq; do
    dpkg-query --show --showformat='${db:Status-Status}' "$pkg" 2>/dev/null | grep -qx installed || missing+=("$pkg")
  done
  if ((${#missing[@]})); then
    apt-get update -qq
    apt-get install -y -qq --no-install-recommends "${missing[@]}" >/dev/null
    log "installed: ${missing[*]}"
  else
    skip 'all present'
  fi
}

fail2ban_setup() {
  log 'fail2ban'
  local changed=0
  # Ubuntu's unit is ssh.service; the shipped filter matches sshd.service and
  # never sees a failure (found blind on all three production nodes, 2026-10-14).
  write_if_changed /etc/fail2ban/filter.d/sshd.local 0644 <<'EOF' && changed=1
# Managed by infra/ci-runner/ci-runner.sh.
[Init]
journalmatch = _SYSTEMD_UNIT=ssh.service + _COMM=sshd
EOF
  write_if_changed /etc/fail2ban/jail.d/10-ci-sshd.local 0644 <<'EOF' && changed=1
# Managed by infra/ci-runner/ci-runner.sh. SSH is open to anywhere (keys only),
# so nothing beyond loopback is exempt.
[DEFAULT]
ignoreip = 127.0.0.1/8 ::1
backend = systemd

[sshd]
enabled = true
port = 22
maxretry = 4
findtime = 10m
bantime = 1h
bantime.increment = true
bantime.factor = 2
bantime.maxtime = 1w
EOF
  systemctl enable --quiet fail2ban
  if ((changed)) || ! systemctl is-active --quiet fail2ban; then
    systemctl restart fail2ban
    log 'fail2ban restarted'
  else
    skip 'fail2ban unchanged'
  fi
}

unattended_setup() {
  log 'unattended-upgrades'
  local changed=0
  write_if_changed /etc/apt/apt.conf.d/52ci-unattended-upgrades 0644 <<'EOF' && changed=1
// Managed by infra/ci-runner/ci-runner.sh. Security updates only. Unlike the
// production nodes this box may reboot itself: nothing on it is state anybody
// keeps, and a job a reboot kills is one rerun. 06:00 UTC is clear of the
// nightly run (ci.yml's schedule).
Unattended-Upgrade::Origins-Pattern {
  "origin=Ubuntu,archive=${distro_codename}-security";
};
Unattended-Upgrade::Remove-Unused-Kernel-Packages "true";
Unattended-Upgrade::Remove-Unused-Dependencies "true";
Unattended-Upgrade::Automatic-Reboot "true";
Unattended-Upgrade::Automatic-Reboot-Time "06:00";
EOF
  write_if_changed /etc/apt/apt.conf.d/20auto-upgrades 0644 <<'EOF' && changed=1
// Managed by infra/ci-runner/ci-runner.sh.
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
APT::Periodic::AutocleanInterval "7";
EOF
  systemctl enable --quiet --now unattended-upgrades
  ((changed)) && log 'configured' || skip 'unchanged'
}

ufw_setup() {
  # 22/tcp from anywhere. With a WireGuard link (wireguard_setup), its UDP port
  # from the other box's public address only. On the box that serves the
  # Turborepo cache (turbo_cache), the cache port from ci-net (this box's own
  # runners) and from wg0 (the other box's runners, through the tunnel), and
  # from nowhere on the public network. The whole rule set is these rules;
  # anything else on the box is drift.
  local rules=("22/tcp comment 'ssh (anywhere, keys only)'") want rule peer
  if [[ -f $WG_ENV ]]; then
    peer="$(sed -n 's/^WG_PEER_ENDPOINT=//p' "$WG_ENV")"
    rules+=("from ${peer} to any port ${WG_PORT} proto udp comment 'wireguard (peer CI box)'")
  fi
  if [[ -f $TURBO_CACHE_ENV ]]; then
    rules+=("from 10.250.0.0/24 to any port ${TURBO_CACHE_PORT} proto tcp comment 'turbo cache (ci-net)'")
    rules+=("in on wg0 to any port ${TURBO_CACHE_PORT} proto tcp comment 'turbo cache (peer, wg0)'")
  fi
  log "ufw: ${#rules[@]} inbound rule(s)"
  want="$(printf 'ufw allow %s\n' "${rules[@]}")"
  if ufw status | grep -q '^Status: active' &&
    [[ $(ufw show added | tail -n +2) == "$want" ]] &&
    ufw status verbose | grep -q 'Default: deny (incoming), allow (outgoing), deny (routed)'; then
    skip 'rules unchanged'
  else
    ufw --force reset >/dev/null
    ufw default deny incoming >/dev/null
    ufw default allow outgoing >/dev/null
    ufw default deny routed >/dev/null
    for rule in "${rules[@]}"; do eval "ufw allow ${rule}" >/dev/null; done
    ufw logging low >/dev/null
    ufw --force enable >/dev/null
    log 'rules applied'
  fi
}

docker_setup() {
  log 'docker engine (download.docker.com)'
  local key=/etc/apt/keyrings/docker.asc tmp fpr
  install -d -m 0755 /etc/apt/keyrings
  tmp="$(mktemp)"
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o "$tmp"
  fpr="$(gpg --show-keys --with-colons "$tmp" 2>/dev/null | awk -F: '$1=="fpr"{print $10; exit}')"
  [[ $fpr == "$DOCKER_APT_FINGERPRINT" ]] || die "Docker's apt key fingerprint is ${fpr}, not ${DOCKER_APT_FINGERPRINT}"
  write_if_changed "$key" 0644 <"$tmp" || true
  rm -f "$tmp"
  local list_changed=0
  write_if_changed /etc/apt/sources.list.d/docker.list 0644 <<EOF && list_changed=1
deb [arch=$(dpkg --print-architecture) signed-by=${key}] https://download.docker.com/linux/ubuntu noble stable
EOF
  if ! dpkg-query --show --showformat='${db:Status-Status}' docker-ce 2>/dev/null | grep -qx installed; then
    apt-get update -qq
    DEBIAN_FRONTEND=noninteractive apt-get install -y -qq \
      docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin >/dev/null
    log "installed $(docker version --format '{{.Server.Version}}')"
  else
    ((list_changed)) && apt-get update -qq
    skip "docker $(docker version --format '{{.Server.Version}}') present (unattended-upgrades does not move it; apt-get upgrade does)"
  fi
  if write_if_changed /etc/docker/daemon.json 0644 <<'EOF'; then
{
  "log-driver": "json-file",
  "log-opts": { "max-size": "50m", "max-file": "3" }
}
EOF
    systemctl restart docker
    log 'daemon.json written, docker restarted'
  fi
  systemctl enable --quiet --now docker containerd
}

runner_user() {
  log 'runner user'
  if id -u runner >/dev/null 2>&1; then
    [[ $(id -u runner) == "$RUNNER_UID" ]] || die "user runner exists with uid $(id -u runner), not ${RUNNER_UID}"
    skip 'runner exists'
  else
    useradd --uid "$RUNNER_UID" --create-home --shell /usr/sbin/nologin runner
  fi
  # docker only: no sudo, and no SSH (lock-ssh's AllowUsers names the admin).
  usermod --groups docker runner
  install -d -m 0755 -o root -g root "$STATE"
}

runner_image() {
  log "runner image ${RUNNER_IMAGE}"
  if docker image inspect "$RUNNER_IMAGE" >/dev/null 2>&1 &&
    [[ $(docker image inspect --format '{{index .Config.Labels "ci.jeiger.context"}}' "$RUNNER_IMAGE") == "$(context_hash)" ]]; then
    skip 'built from this directory already'
    return
  fi
  docker build --pull --quiet \
    --build-arg UBUNTU_IMAGE="$UBUNTU_IMAGE" \
    --build-arg RUNNER_VERSION="$RUNNER_VERSION" \
    --build-arg RUNNER_SHA256="$RUNNER_SHA256" \
    --build-arg DOCKER_APT_FINGERPRINT="$DOCKER_APT_FINGERPRINT" \
    --build-arg GH_KEYRING_SHA256="$GH_KEYRING_SHA256" \
    --build-arg KUBECTL_VERSION="$KUBECTL_VERSION" \
    --build-arg KUBECTL_SHA256="$KUBECTL_SHA256" \
    --label ci.jeiger.context="$(context_hash)" \
    -t "$RUNNER_IMAGE" "$HERE" >/dev/null
  log 'built'
}

# The image is rebuilt when anything that goes into it changes.
context_hash() {
  cat "$HERE/Dockerfile" "$HERE/entrypoint.sh" "$HERE/job-started.sh" "$HERE/versions.env" | sha256sum | cut -c1-16
}

units() {
  local n="$1" i changed=0 cpus
  cpus=$(($(nproc) / n))
  ((cpus >= 1)) || die "fewer cores ($(nproc)) than instances (${n})"
  log "systemd: ${n} instance(s), ${INSTANCE_MEMORY_GIB} GiB and ${cpus} cores each"
  install -d -m 0755 "$CONF_DIR" "$LIBEXEC"
  write_if_changed "$CONF_DIR/ci-runner.env" 0644 <<EOF && changed=1
# Managed by infra/ci-runner/ci-runner.sh.
RUNNER_IMAGE=${RUNNER_IMAGE}
DIND_IMAGE=${DIND_IMAGE}
EOF
  write_if_changed "$LIBEXEC/instance.sh" 0755 <"$HERE/instance.sh" && changed=1

  docker network inspect ci-net >/dev/null 2>&1 ||
    docker network create --driver bridge --subnet 10.250.0.0/24 ci-net >/dev/null
  registry_mirror

  write_if_changed /etc/systemd/system/ci-runner@.service 0644 <<EOF && changed=1
# Managed by infra/ci-runner/ci-runner.sh.
[Unit]
Description=jeiger-ci runner instance %i
After=docker.service network-online.target
Requires=docker.service
Wants=network-online.target
ConditionPathExists=${STATE}/%i/.runner

[Service]
User=runner
Group=docker
ExecStartPre=${LIBEXEC}/instance.sh prepare %i
ExecStart=${LIBEXEC}/instance.sh run %i
ExecStop=${LIBEXEC}/instance.sh stop %i
ExecStopPost=${LIBEXEC}/instance.sh stop %i
# One job per container: the runner exits after it, and this starts a new one.
Restart=always
RestartSec=3
TimeoutStopSec=60

[Install]
WantedBy=multi-user.target
EOF
  for ((i = 1; i <= n; i++)); do
    write_if_changed "/etc/systemd/system/ci-runner-${i}.slice" 0644 <<EOF && changed=1
# Managed by infra/ci-runner/ci-runner.sh. Instance ${i}'s runner, its dockerd
# and every container a job starts there share this cap. MemoryMax only, no
# MemoryHigh: above MemoryHigh the kernel throttles the whole instance to
# reclaim, and the first run on this box (6 x 7 GiB, MemoryHigh 6G) sat at
# 90-98% memory stall with Cassandra's health check timing out, rather than
# failing. A job that truly needs more than the cap is OOM-killed, which says so.
# AllowedCPUs: cores of its own. Node and Vitest size their pools from the
# process's affinity, and while every instance saw all the box's cores each
# job's Vitest started a worker per core: a property test that takes 0.8 s on
# a hosted runner timed out at 9.5 s here (5 s limit), beside four shards
# booting their stores.
[Unit]
Description=jeiger-ci instance ${i}

[Slice]
MemoryMax=${INSTANCE_MEMORY_GIB}G
MemorySwapMax=0
AllowedCPUs=$(((i - 1) * cpus))-$((i * cpus - 1))
EOF
    install -d -m 0700 -o runner -g runner "$STATE/$i"
    # The job's checkout and /tmp, mounted at the same paths in the runner and
    # its daemon (instance.sh). /tmp is sticky and world-writable, as /tmp is.
    install -d -m 0755 -o runner -g runner "/srv/ci-work/$i" "/srv/ci-work/$i/work"
    install -d -m 1777 -o root -g root "/srv/ci-work/$i/tmp"
  done
  # An instance beyond the count (RUNNERS lowered) is stopped and disabled, and
  # keeps its registration so raising the count again needs no token.
  for unit in /etc/systemd/system/ci-runner-*.slice; do
    i="${unit##*/ci-runner-}"
    i="${i%.slice}"
    if ((i > n)); then
      systemctl disable --quiet --now "ci-runner@${i}.service" 2>/dev/null || true
      skip "instance ${i} is beyond ${n}: disabled"
    fi
  done
  systemctl daemon-reload
  for ((i = 1; i <= n; i++)); do
    if [[ -f $STATE/$i/.runner ]]; then
      systemctl enable --quiet "ci-runner@${i}.service"
      if ((changed)) && systemctl is-active --quiet "ci-runner@${i}.service"; then
        # A unit or image change reaches a busy instance after its current job:
        # the new container is started by the restart that follows it.
        skip "instance ${i}: picks up the change after its current job"
      else
        systemctl start "ci-runner@${i}.service"
      fi
    else
      skip "instance ${i}: not registered yet (ci-runner.sh register)"
    fi
  done
}

# The pull-through Docker Hub mirror (TASK-166): every instance's daemon pulls
# through it (instance.sh, --registry-mirror), so an image the box has fetched
# once is a LAN copy for the other instances and for an instance whose image
# store was just emptied by its cap. Docker Hub credentials, if any, live only
# in REGISTRY_MIRROR_ENV (root, 0600: REGISTRY_PROXY_USERNAME and
# REGISTRY_PROXY_PASSWORD), which the mirror reads and no job can: the runner
# and its daemon see the mirror only over HTTP on ci-net. Unauthenticated
# without the file. The registry evicts what it has not served for
# REGISTRY_PROXY_TTL (7 days by default).
registry_mirror() {
  local current env_args=()
  current="$(docker inspect --format '{{.Config.Image}}' ci-registry-mirror 2>/dev/null || true)"
  if [[ -n $current && $current != "$REGISTRY_IMAGE" ]]; then
    log "registry mirror: image pin moved (${current} -> ${REGISTRY_IMAGE}); recreating, data kept"
    docker rm -f ci-registry-mirror >/dev/null
    current=''
  fi
  if [[ -n $current ]]; then
    [[ $(docker inspect --format '{{.State.Running}}' ci-registry-mirror) == true ]] ||
      docker start ci-registry-mirror >/dev/null
    skip 'registry mirror: running'
    return
  fi
  [[ -f $REGISTRY_MIRROR_ENV ]] && env_args=(--env-file "$REGISTRY_MIRROR_ENV")
  log "registry mirror: starting ${REGISTRY_IMAGE}"
  docker run -d --name ci-registry-mirror --restart unless-stopped \
    --network ci-net \
    --env REGISTRY_PROXY_REMOTEURL=https://registry-1.docker.io \
    "${env_args[@]}" \
    --volume ci-registry-mirror-data:/var/lib/registry \
    --log-opt max-size=20m --log-opt max-file=3 \
    "$REGISTRY_IMAGE" >/dev/null
}

# The WireGuard link between the CI boxes (TASK-166), on a box holding WG_ENV
# (root, 0600): WG_ADDRESS (this box's tunnel address, e.g. 10.251.0.1/24),
# WG_PEER_PUBLIC_KEY, WG_PEER_ENDPOINT (the other box's public address) and
# WG_PEER_ADDRESS (its tunnel address, /32). The private key is generated here,
# into /etc/wireguard/wg0.key (0600), the first time and never leaves the box:
# wg0.conf loads it with PostUp, so it is in no file this script writes from
# the repository. The public key it prints is what the other box's
# WG_PEER_PUBLIC_KEY takes. UFW admits WG_PORT/udp from WG_PEER_ENDPOINT only.
wireguard_setup() {
  if [[ ! -f $WG_ENV ]]; then
    skip 'wireguard: no link on this box (no wireguard.env)'
    return
  fi
  local address peer_key endpoint peer_address
  address="$(sed -n 's/^WG_ADDRESS=//p' "$WG_ENV")"
  peer_key="$(sed -n 's/^WG_PEER_PUBLIC_KEY=//p' "$WG_ENV")"
  endpoint="$(sed -n 's/^WG_PEER_ENDPOINT=//p' "$WG_ENV")"
  peer_address="$(sed -n 's/^WG_PEER_ADDRESS=//p' "$WG_ENV")"
  [[ -n $address && -n $endpoint && -n $peer_address ]] ||
    die "wireguard: ${WG_ENV} needs WG_ADDRESS, WG_PEER_ENDPOINT and WG_PEER_ADDRESS"
  command -v wg >/dev/null || DEBIAN_FRONTEND=noninteractive apt-get install -y -qq wireguard-tools >/dev/null
  install -d -m 0700 /etc/wireguard
  if [[ ! -f /etc/wireguard/wg0.key ]]; then
    (umask 077 && wg genkey >/etc/wireguard/wg0.key)
    log 'wireguard: generated this box'"'"'s private key'
  fi
  log "wireguard: this box's public key is $(wg pubkey </etc/wireguard/wg0.key) (the other box's WG_PEER_PUBLIC_KEY)"
  if [[ -z $peer_key ]]; then
    skip 'wireguard: WG_PEER_PUBLIC_KEY is empty; set it from the other box and run host again'
    return
  fi
  if write_if_changed /etc/wireguard/wg0.conf 0600 <<WG; then
# Managed by infra/ci-runner/ci-runner.sh. The private key is /etc/wireguard/wg0.key.
[Interface]
Address = ${address}
ListenPort = ${WG_PORT}
PostUp = wg set %i private-key /etc/wireguard/wg0.key

[Peer]
PublicKey = ${peer_key}
Endpoint = ${endpoint}:${WG_PORT}
AllowedIPs = ${peer_address}
PersistentKeepalive = 25
WG
    systemctl enable --quiet wg-quick@wg0
    systemctl restart wg-quick@wg0
    log 'wireguard: wg0 (re)started'
  else
    systemctl enable --quiet --now wg-quick@wg0
    skip 'wireguard: wg0 unchanged'
  fi
}

# The shared Turborepo remote cache (TASK-166), on the box holding
# TURBO_CACHE_ENV (root, 0600: TURBO_TOKEN=<token>) and a WireGuard link
# (wireguard_setup). It listens on this box's wg0 address only, so the other
# box's runners reach it through the tunnel and nothing on the public network
# reaches it at all (operator, 2026-10-25: no plain HTTP between the boxes).
# The same token is the repository secret TURBO_TOKEN, and vars.TURBO_API is
# http://<this box's wg0 address>:TURBO_CACHE_PORT. ci.yml reads and writes it
# on a pull request only (TURBO_CACHE). Host networking, so UFW (ufw_setup)
# admits a client; a port Docker publishes would bypass it. Entries unread for
# 7 days go (cron).
turbo_cache() {
  if [[ ! -f $TURBO_CACHE_ENV ]]; then
    skip 'turbo cache: not this box (no turbo-cache.env)'
    return
  fi
  [[ -f $WG_ENV ]] || die "turbo cache: ${TURBO_CACHE_ENV} needs the WireGuard link (${WG_ENV})"
  local current address
  address="$(sed -n 's/^WG_ADDRESS=//p' "$WG_ENV")"
  address="${address%/*}"
  if ! ip -4 -o addr show dev wg0 2>/dev/null | grep -q " ${address}/"; then
    skip "turbo cache: wg0 does not carry ${address} yet (the peer's public key?); not starting it"
    return
  fi
  # The image runs as its own `app` user (uid 1001 in 2.14.4, checked with
  # `docker exec ci-turbo-cache id`); a directory it cannot enter answers every
  # artifact request with a 500 (EACCES), while /v8/artifacts/status still says
  # "enabled". chown, because install -d leaves an existing directory's owner.
  install -d -m 0700 "$TURBO_CACHE_DIR"
  chown 1001:1001 "$TURBO_CACHE_DIR"
  write_if_changed /etc/cron.daily/turbo-cache-evict 0755 <<CRON || true
#!/bin/sh
# Managed by infra/ci-runner/ci-runner.sh: turbo cache entries unread for 7 days.
find ${TURBO_CACHE_DIR} -type f -atime +7 -delete
CRON
  current="$(docker inspect --format '{{.Config.Image}}' ci-turbo-cache 2>/dev/null || true)"
  if [[ -n $current && $current != "$TURBO_CACHE_IMAGE" ]]; then
    log "turbo cache: image pin moved (${current} -> ${TURBO_CACHE_IMAGE}); recreating, data kept"
    docker rm -f ci-turbo-cache >/dev/null
    current=''
  elif [[ -n $current ]] &&
    ! docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' ci-turbo-cache | grep -qx "HOST=${address}"; then
    log "turbo cache: bind address is now ${address}; recreating, data kept"
    docker rm -f ci-turbo-cache >/dev/null
    current=''
  fi
  if [[ -n $current ]]; then
    [[ $(docker inspect --format '{{.State.Running}}' ci-turbo-cache) == true ]] ||
      docker start ci-turbo-cache >/dev/null
    skip 'turbo cache: running'
    return
  fi
  log "turbo cache: starting ${TURBO_CACHE_IMAGE} on :${TURBO_CACHE_PORT}"
  docker run -d --name ci-turbo-cache --restart unless-stopped \
    --network host \
    --env-file "$TURBO_CACHE_ENV" \
    --env HOST="$address" \
    --env PORT="$TURBO_CACHE_PORT" \
    --env STORAGE_PROVIDER=local \
    --env STORAGE_PATH=/data \
    --env STORAGE_PATH_USE_TMP_FOLDER=false \
    --volume "${TURBO_CACHE_DIR}:/data" \
    --memory 1g \
    --log-opt max-size=20m --log-opt max-file=3 \
    "$TURBO_CACHE_IMAGE" >/dev/null
}

# ---------------------------------------------------------------------------
# lock-ssh
# ---------------------------------------------------------------------------
lock_ssh() {
  local keys="/home/${ADMIN_USER}/.ssh/authorized_keys"
  [[ -s $keys ]] || die "${keys} is empty: locking sshd now would lock everyone out. Nothing changed."
  log 'sshd: keys only, no root, no passwords'
  local dropin=/etc/ssh/sshd_config.d/10-ci.conf
  # 10- sorts before cloud-init's 50-cloud-init.conf, and sshd keeps the first
  # value it reads for each keyword — so these win over its PasswordAuthentication yes.
  if write_if_changed "$dropin" 0600 <<EOF; then
# Managed by infra/ci-runner/ci-runner.sh.
PermitRootLogin no
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitEmptyPasswords no
PubkeyAuthentication yes
AuthenticationMethods publickey
AllowUsers ${ADMIN_USER}
MaxAuthTries 3
LoginGraceTime 20
X11Forwarding no
AllowAgentForwarding no
AllowTcpForwarding no
EOF
    if sshd -t; then
      systemctl reload ssh
      log 'sshd reloaded'
    else
      rm -f "$dropin"
      die 'sshd rejected the config; it was removed and sshd left alone'
    fi
  else
    skip 'drop-in unchanged'
  fi
  local effective
  effective="$(sshd -T | grep -E '^(permitrootlogin|passwordauthentication|kbdinteractiveauthentication|allowusers) ')"
  printf '    %s\n' "${effective//$'\n'/$'\n'    }"
  grep -qx 'permitrootlogin no' <<<"$effective" && grep -qx 'passwordauthentication no' <<<"$effective" ||
    die 'sshd -T does not show root and password login off'
  cat <<EOF

Keep this session open. From another terminal:
  ssh ${ADMIN_USER}@<this host>                              # must work
  ssh root@<this host>                                       # must be refused
  ssh -o PubkeyAuthentication=no ${ADMIN_USER}@<this host>   # must be refused
EOF
}

# ---------------------------------------------------------------------------
# register
# ---------------------------------------------------------------------------
register() {
  local n token i todo=()
  n="$(instance_count)"
  for ((i = 1; i <= n; i++)); do
    [[ -f $STATE/$i/.runner ]] || todo+=("$i")
  done
  if ((${#todo[@]} == 0)); then
    skip "all ${n} instance(s) are registered; no token needed"
    return
  fi
  docker image inspect "$RUNNER_IMAGE" >/dev/null 2>&1 || die "no ${RUNNER_IMAGE}: run ci-runner.sh host first"
  [[ -t 0 ]] && printf 'registration token (not echoed): ' >&2
  IFS= read -rs token || true
  [[ -t 0 ]] && echo >&2
  [[ -n $token ]] || die 'no token on stdin'
  for i in "${todo[@]}"; do
    # Named after the box, so a second box (CI_HOSTNAME=jeiger-ci-b) registers
    # jeiger-ci-b-<n>: with the first box's names, `--replace` would take over
    # its runners. Every box carries the one label ci.yml asks for, jeiger-ci.
    log "registering ${CI_HOSTNAME}-${i}"
    install -d -m 0700 -o runner -g runner "$STATE/$i"
    # -e NAME with no value: docker passes it from this process's environment,
    # so the token is in no argv and no file. The container is removed on exit.
    ACTIONS_RUNNER_INPUT_TOKEN="$token" docker run --rm --network ci-net \
      --env ACTIONS_RUNNER_INPUT_TOKEN \
      --volume "$STATE/$i:/config" \
      "$RUNNER_IMAGE" register "${CI_HOSTNAME}-${i}" "$REPO_URL"
    chmod 0600 "$STATE/$i"/.runner "$STATE/$i"/.credentials "$STATE/$i"/.credentials_rsaparams
    systemctl enable --quiet --now "ci-runner@${i}.service"
  done
  unset token
}

# ---------------------------------------------------------------------------
# status (read-only)
# ---------------------------------------------------------------------------
status() {
  log 'instances'
  systemctl list-units --all --no-legend 'ci-runner@*.service' || true
  docker ps --format '{{.Names}}\t{{.Status}}' --filter name=ci- | sort
  log 'memory'
  free -h | head -2
  # A dash in a slice name is nesting (ci.slice/ci-runner.slice/ci-runner-1.slice),
  # so ask systemd rather than guess the cgroup path.
  for unit in /etc/systemd/system/ci-runner-*.slice; do
    [[ -f $unit ]] || continue
    systemctl show "${unit##*/}" -p Id -p MemoryMax -p MemoryCurrent | paste -sd' ' | sed 's/^/    /'
  done
  log 'credential files'
  find "$STATE" -maxdepth 2 -name '.*' -type f -printf '    %m %u %p\n' | sort
  log 'firewall'
  ufw status verbose
  log 'fail2ban'
  fail2ban-client status sshd | sed 's/^/    /'
  log 'sshd'
  sshd -T | grep -E '^(permitrootlogin|passwordauthentication|allowusers) ' | sed 's/^/    /'
}

case "${1-}" in
host)
  admin_user
  hostname_setup
  packages
  fail2ban_setup
  unattended_setup
  ufw_setup
  wireguard_setup
  docker_setup
  runner_user
  runner_image
  units "$(instance_count)"
  turbo_cache
  log 'done. Next: register (token on stdin), then lock-ssh once every admin key logs in.'
  ;;
keys) admin_user ;;
lock-ssh) lock_ssh ;;
register) register ;;
status) status ;;
*)
  sed -n '2,/^set -euo/p' "$0" | sed '$d'
  exit 2
  ;;
esac
