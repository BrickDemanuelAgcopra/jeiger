#!/usr/bin/env bash
# The production operator's account on a k3s server node (ADR-174, TASK-108d).
#
#   scp -r infra/ops/prod-operator jeiger-1:~/prod-operator
#   ssh jeiger-1 'sudo ~/prod-operator/setup-host.sh'
#   ssh jeiger-1 'sudo ~/prod-operator/setup-host.sh --verify'
#
# Run AFTER infra/k8s/bootstrap/01-harden-vps.sh, as the admin user with sudo.
# Each step checks its end state first, so a second run changes nothing.
#
# What it leaves:
#   claude-ops    a login shell for `sudo -iu claude-ops`, no password, no sudo,
#                 and no SSH — sshd's AllowUsers (01-harden-vps.sh) names only
#                 the admin user, which is checked below rather than assumed.
#   packages      git, gh, jq, ripgrep (Claude Code's search needs ripgrep).
#   /etc/claude-code/managed-settings.json   the deny rules; bypass mode off.
#   /etc/claude-code/CLAUDE.md               the pointer to PROD-OPERATOR.md.
#                 Both root:root 0644 — readable by claude-ops, not writable,
#                 and managed settings outrank every user or project setting.
#
# It does NOT install Claude Code, sign in, create the GitHub token or the
# kubeconfig: the first three are the owner's (their account), the last is
# observer-access.sh (TASK-108e). docs/ops/PROD-OPERATOR.md — Host setup —
# has the order.

set -euo pipefail

readonly OPERATOR="${OPERATOR_USER:-claude-ops}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
readonly HERE
readonly POLICY_DIR='/etc/claude-code'

C_GREEN=$'\e[32m' C_YELLOW=$'\e[33m' C_RED=$'\e[31m' C_DIM=$'\e[2m' C_OFF=$'\e[0m'
[[ -t 1 ]] || C_GREEN='' C_YELLOW='' C_RED='' C_DIM='' C_OFF=''
log() { printf '%s==>%s %s\n' "$C_GREEN" "$C_OFF" "$*"; }
skip() { printf '%s -- %s%s\n' "$C_DIM" "$*" "$C_OFF"; }
warn() { printf '%swarn:%s %s\n' "$C_YELLOW" "$C_OFF" "$*" >&2; }
die() {
  printf '%serror:%s %s\n' "$C_RED" "$C_OFF" "$*" >&2
  exit 1
}

VERIFY_ONLY=0
case "${1-}" in
  '') ;;
  --verify) VERIFY_ONLY=1 ;;
  *) die "unknown argument: $1" ;;
esac

[[ $EUID -eq 0 ]] || die 'run with sudo: it creates a user and writes /etc/claude-code.'

verify() {
  local failed=0
  check() {
    if eval "$2"; then
      printf '  PASS  %s\n' "$1"
    else
      printf '  FAIL  %s\n' "$1"
      failed=1
    fi
  }
  log "verify ${OPERATOR}"
  check "user ${OPERATOR} exists" "id -u '$OPERATOR' >/dev/null 2>&1"
  check 'password locked' "passwd -S '$OPERATOR' 2>/dev/null | awk '{print \$2}' | grep -qx L"
  check 'not in sudo or admin' "! id -nG '$OPERATOR' 2>/dev/null | tr ' ' '\n' | grep -qxE 'sudo|admin|wheel'"
  check 'no sudoers entry' "! grep -rqsw '$OPERATOR' /etc/sudoers /etc/sudoers.d"
  check 'sshd refuses it (AllowUsers)' "sshd -T 2>/dev/null | awk '\$1==\"allowusers\"' | grep -q . && ! sshd -T 2>/dev/null | awk '\$1==\"allowusers\"{for(i=2;i<=NF;i++) print \$i}' | grep -qx '$OPERATOR'"
  check 'managed-settings.json root-owned 0644' "[[ \$(stat -c '%U:%G %a' $POLICY_DIR/managed-settings.json 2>/dev/null) == 'root:root 644' ]]"
  check 'managed-settings.json matches the repo' "cmp -s '$HERE/managed-settings.json' $POLICY_DIR/managed-settings.json"
  check 'bypass mode disabled' "jq -e '.permissions.disableBypassPermissionsMode == \"disable\"' $POLICY_DIR/managed-settings.json >/dev/null"
  check 'managed CLAUDE.md root-owned 0644' "[[ \$(stat -c '%U:%G %a' $POLICY_DIR/CLAUDE.md 2>/dev/null) == 'root:root 644' ]]"
  check "${OPERATOR} cannot write the policy" "! sudo -u '$OPERATOR' test -w $POLICY_DIR/managed-settings.json"
  check 'git gh jq rg installed' 'command -v git >/dev/null && command -v gh >/dev/null && command -v jq >/dev/null && command -v rg >/dev/null'
  return "$failed"
}

if ((VERIFY_ONLY)); then
  verify && log 'OK' || die 'verification failed'
  exit 0
fi

[[ -f $HERE/managed-settings.json && -f $HERE/operator-CLAUDE.md ]] ||
  die "managed-settings.json and operator-CLAUDE.md must sit beside this script (${HERE})."

# ---------------------------------------------------------------------------
# 1. Packages
# ---------------------------------------------------------------------------
log 'packages'
missing=()
for pair in git:git gh:gh jq:jq rg:ripgrep; do
  command -v "${pair%%:*}" >/dev/null || missing+=("${pair##*:}")
done
if ((${#missing[@]})); then
  DEBIAN_FRONTEND=noninteractive apt-get update -qq
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "${missing[@]}"
else
  skip 'git, gh, jq, ripgrep already installed'
fi

# The policy is validated before it replaces anything: a malformed managed file
# is a policy that silently does not apply.
jq -e '.permissions.deny | length > 0' "$HERE/managed-settings.json" >/dev/null ||
  die 'managed-settings.json is not valid JSON with a deny list; nothing was changed.'

# ---------------------------------------------------------------------------
# 2. The account
# ---------------------------------------------------------------------------
log "user ${OPERATOR}"
if id -u "$OPERATOR" >/dev/null 2>&1; then
  skip "user ${OPERATOR} exists"
else
  adduser --disabled-password --gecos 'JEIGER production operator (ADR-174)' "$OPERATOR"
fi
passwd --lock "$OPERATOR" >/dev/null
for group in sudo admin wheel; do
  if id -nG "$OPERATOR" | tr ' ' '\n' | grep -qx "$group"; then
    gpasswd --delete "$OPERATOR" "$group" >/dev/null
    warn "removed ${OPERATOR} from ${group}"
  fi
done
chmod 0750 "/home/${OPERATOR}"

# Not a check this script can fix: if sshd admits everybody, 01-harden-vps.sh
# has not run, and this account would be reachable over SSH by anyone who ever
# got a key into it.
if ! sshd -T 2>/dev/null | awk '$1=="allowusers"' | grep -q .; then
  warn 'sshd has no AllowUsers: run infra/k8s/bootstrap/01-harden-vps.sh before using this account.'
fi

# ---------------------------------------------------------------------------
# 3. The managed policy
# ---------------------------------------------------------------------------
log "${POLICY_DIR}"
install -d -m 0755 -o root -g root "$POLICY_DIR"
for pair in managed-settings.json:managed-settings.json operator-CLAUDE.md:CLAUDE.md; do
  src="$HERE/${pair%%:*}"
  dst="$POLICY_DIR/${pair##*:}"
  if cmp -s "$src" "$dst"; then
    skip "${dst} unchanged"
  else
    install -m 0644 -o root -g root "$src" "$dst"
    log "${dst} written"
  fi
done

printf '\n'
verify && log 'OK' || die 'verification failed'
