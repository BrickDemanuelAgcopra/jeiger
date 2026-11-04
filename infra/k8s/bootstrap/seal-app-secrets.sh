#!/usr/bin/env bash
# Generate and seal the application plane's Secrets for a real environment
# (TASK-096b) — infra/helm/jeiger/docs/SECRETS.md, as one command.
#
#   sudo ./seal-app-secrets.sh staging                 # the Secrets SECRETS.md lists
#   sudo ./seal-app-secrets.sh staging --ghcr-pull     # the registry credential (asks)
#   sudo ./seal-app-secrets.sh staging --print-smoke   # the deploy gate's two passwords
#   sudo ./seal-app-secrets.sh staging --smtp-url      # the SES relay, merged in (asks)
#   sudo ./seal-app-secrets.sh staging --stripe        # real Stripe keys, merged in (asks)
#   sudo ./seal-app-secrets.sh staging --telnyx        # Telnyx SMS and voice, merged in (asks)
#   sudo ./seal-app-secrets.sh staging --canva-secret  # Canva's client secret, merged in (asks)
#   sudo ./seal-app-secrets.sh prod --google-oauth     # Google sign-in's client secret, merged in (asks)
#
# The application-plane twin of infra/k8s/data/seal-secrets.sh, and it runs
# where that one does: on a server node, as root, AFTER the data plane is up —
# every store password is read back out of the live `<env>-data` Secrets, which
# is the only place they exist (SECRETS.md: "They are not recoverable from the
# SealedSecrets").
#
# It writes SealedSecrets only:
#
#   infra/k8s/secrets/<env>/{jeiger-api-core,jeiger-api-worker,
#     jeiger-notification-worker,jeiger-indexer,jeiger-colyseus,
#     jeiger-web-consumer,jeiger-web-business,jeiger-web-admin,
#     jeiger-key-material}.sealedsecret.yaml
#   infra/k8s/secrets/keda/jeiger-redis-<env>.sealedsecret.yaml
#   infra/k8s/secrets/staging/jeiger-staging-seed.sealedsecret.yaml   (staging only)
#   infra/k8s/secrets/<env>/ghcr-pull.sealedsecret.yaml                (--ghcr-pull)
#
# Applying them is a separate step (`kubectl apply -f`), and committing them is
# safe: they decrypt only inside this cluster, bound to namespace and name.
#
# Every value is written to a 0700 temporary directory and handed to seal.sh as
# `--from-file=` — never as an argument — and the directory is removed on exit.
# Nothing secret is printed, except by --print-smoke, which exists to print two
# passwords to the operator's own terminal and nowhere else.
#
# The values that must be IDENTICAL across Secrets (GAME_SERVICE_TOKEN in
# api-core and colyseus; CMS_REVALIDATE_SECRET in api-worker and web-consumer;
# NOTIFICATION_UNSUBSCRIBE_SECRET in api-core, api-worker and
# notification-worker) are generated once and sealed into each from one file.
#
# Stripe's credentials are asked for at hidden prompts. SMS is not: every
# TELNYX_* is optional, so an environment starts with SMS unavailable and
# --telnyx merges the real values in later (TASK-111, ADR-175).
# An empty answer still seals something non-empty, so the schema accepts it and
# the deployables start, and every payment and SMS fails until the real value is
# sealed by hand (delete the file, re-run). What it seals depends on the key:
#   - an account identifier (IDENTIFIERS: an SID, a client ID) seals the
#     placeholder `not-configured` — knowing it lets nobody do anything;
#   - every other key is a secret, and two of them VERIFY inbound webhooks
#     (STRIPE_WEBHOOK_SECRET): a string printed in this repo
#     there would let anyone sign a `payment_intent.succeeded` the API accepts
#     (the controller refuses only '' and `whsec_replace_me`). So an unanswered
#     secret seals either the value its reader itself refuses (ABSENT: the two
#     Stripe secrets, which then answer 503) or a random 32-byte value that is
#     never kept or shown — nobody, the operator included, can sign with it.
# The run lists which keys it left unanswered.
#
# It refuses to overwrite a SealedSecret that already exists: a second run
# would rotate GAME_SERVICE_TOKEN in api-core and not in a colyseus that has
# not restarted, and `pii.key` cannot be rotated at all without a migration.

set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"

ENV_NAME="${1-}"
MODE="${2-secrets}"
[[ $ENV_NAME == staging || $ENV_NAME == prod ]] ||
  die 'usage: seal-app-secrets.sh <staging|prod> [--ghcr-pull | --print-smoke | --smtp-url | --stripe | --telnyx | --canva-secret | --google-oauth]'
case "$MODE" in
  secrets | --ghcr-pull | --print-smoke | --smtp-url | --stripe | --telnyx | --canva-secret | --google-oauth) ;;
  *) die "unknown argument: ${MODE}" ;;
esac

require_root
require_cmd openssl kubectl kubeseal base64
readonly NS="$ENV_NAME"
readonly DATA_NS="${ENV_NAME}-data"
readonly SEAL="${BOOTSTRAP_DIR}/seal.sh"
readonly OUT_DIR="${BOOTSTRAP_DIR}/../secrets"

WORK="$(mktemp -d)"
chmod 700 "$WORK"
trap 'rm -rf -- "$WORK"' EXIT

sealed_path() { printf '%s/%s/%s.sealedsecret.yaml' "$OUT_DIR" "$1" "$2"; }

# seal <namespace> <name> KEY=file ...
seal() {
  local ns="$1" name="$2" args=() pair
  shift 2
  [[ ! -e $(sealed_path "$ns" "$name") ]] ||
    die "$(sealed_path "$ns" "$name") already exists. This script never rotates; see the header."
  for pair in "$@"; do args+=("--from-file=${pair%%=*}=${pair#*=}"); done
  "$SEAL" "$ns" "$name" "${args[@]}" >/dev/null
  [[ -s $(sealed_path "$ns" "$name") ]] || die "seal.sh wrote nothing for ${ns}/${name}"
  log "sealed ${ns}/${name}"
}

# put <file> <value> — no trailing newline. Values reach this function from
# variables, never from the command line.
put() { printf '%s' "$2" >"$1"; }
hex32() { openssl rand -hex 32 | tr -d '\n' >"$1"; }

# The `encryptedData` entries of a sealed manifest, one `    KEY: value` line each.
sealed_entries() { awk '/^  encryptedData:$/ { inside = 1; next } /^  [^ ]/ { inside = 0 } inside && /^    [A-Za-z0-9_.-]+: / { print }' "$1"; }

# held_to_cluster <name> — the committed ${NS}/<name> is what the cluster runs:
# every key it seals has the ciphertext the live SealedSecret has, so a merge
# never lands a stale file over a newer Secret. Refuses, sealing nothing, on
# the first key that differs (TASK-191's --stripe check; --canva-secret too).
held_to_cluster() {
  local name="$1" file line key live
  file="$(sealed_path "$NS" "$name")"
  while IFS= read -r line; do
    key="${line#    }"
    key="${key%%:*}"
    live="$(kube -n "$NS" get sealedsecret "$name" -o "jsonpath={.spec.encryptedData.${key}}")" ||
      die "could not read the live SealedSecret ${NS}/${name}; nothing was sealed."
    [[ "    ${key}: ${live}" == "$line" ]] ||
      die "${file}'s ${key} is not the ciphertext the cluster runs; nothing was sealed. Start from the commit the cluster was applied from."
  done < <(sealed_entries "$file")
}

# --- --print-smoke ------------------------------------------------------------
# STAGING_ACCOUNTS' two gate accounts (packages/contracts: consumer-primary,
# role-super_admin), derived exactly as `stagingPasswordFor` derives them:
# `Jg1!` + base64url(HKDF-SHA256(secret, salt "", info <key>, 24 bytes)).
# Checked against the TypeScript on 2026-10-12.
if [[ $MODE == --print-smoke ]]; then
  [[ $ENV_NAME == staging ]] || die 'production has no seeded accounts (PRD §12 q204).'
  require_cmd python3
  [[ -t 1 ]] || die '--print-smoke prints to a terminal only; do not redirect it.'
  kube -n "$NS" get secret jeiger-staging-seed -o jsonpath='{.data.STAGING_SEED_SECRET}' |
    base64 -d >"${WORK}/seed"
  [[ -s ${WORK}/seed ]] || die "no jeiger-staging-seed in ${NS} yet — apply the SealedSecrets first."
  # HKDF in python3 reading the seed from its 0700 file: `openssl kdf` would
  # need the secret as an argument, which every account on the node can read
  # in /proc while it runs. One HMAC block covers the 24 bytes.
  derive() {
    printf 'Jg1!%s' "$(python3 -I -c '
import base64, hashlib, hmac, sys
ikm = open(sys.argv[1], "rb").read()
prk = hmac.new(b"\0" * 32, ikm, hashlib.sha256).digest()
okm = hmac.new(prk, sys.argv[2].encode() + b"\x01", hashlib.sha256).digest()[:24]
print(base64.urlsafe_b64encode(okm).decode().rstrip("="), end="")
' "${WORK}/seed" "$1")"
  }
  printf '\nGitHub environment secrets for `staging` (paste each at gh'"'"'s hidden prompt):\n\n'
  printf '  SMOKE_USER_EMAIL      staging-consumer@example.test\n'
  printf '  SMOKE_USER_PASSWORD   %s\n' "$(derive consumer-primary)"
  printf '  SMOKE_ADMIN_EMAIL     staging-super_admin@example.test\n'
  printf '  SMOKE_ADMIN_PASSWORD  %s\n\n' "$(derive role-super_admin)"
  exit 0
fi

# --- --ghcr-pull --------------------------------------------------------------
# The same classic `read:packages` token the data plane's ghcr-pull holds, for
# the application namespace (`global.imagePullSecrets` names it).
if [[ $MODE == --ghcr-pull ]]; then
  [[ -t 0 ]] || die '--ghcr-pull reads the token from a terminal: run it with ssh -t.'
  read -rp 'GitHub user that owns the token: ' ghcr_user
  [[ $ghcr_user =~ ^[A-Za-z0-9-]+$ ]] || die 'not a GitHub user name.'
  read -rsp 'Token (read:packages only; not echoed): ' ghcr_token
  printf '\n'
  [[ $ghcr_token =~ ^ghp_[A-Za-z0-9]{30,}$ ]] ||
    die 'that does not look like a classic token (ghp_…). Fine-grained tokens cannot pull from GHCR.'
  auth="$(printf '%s:%s' "$ghcr_user" "$ghcr_token" | base64 -w0)"
  printf '{"auths":{"ghcr.io":{"auth":"%s"}}}' "$auth" >"${WORK}/dockerconfigjson"
  unset ghcr_token auth
  seal "$NS" ghcr-pull ".dockerconfigjson=${WORK}/dockerconfigjson"
  file="$(sealed_path "$NS" ghcr-pull)"
  sed -i 's#^  template:$#  template:\n    type: kubernetes.io/dockerconfigjson#' "$file"
  grep -q '^    type: kubernetes.io/dockerconfigjson$' "$file" || die "could not set the type in ${file}"
  log "done. Apply with: kubectl apply -f ${file}"
  exit 0
fi

# --- --smtp-url ---------------------------------------------------------------
# TASK-112 (PRD §12 q1222): the Amazon SES SMTP relay, as `SMTP_URL`, MERGED
# into the notification-worker's existing SealedSecret. The secrets mode never
# seals it: an environment runs without email (the adapter reports
# unavailable), while any placeholder URL would be dialled.
#
# It asks for the two values in the SES console's SMTP credentials CSV and
# builds the URL itself, because the IAM-derived password routinely holds `/`,
# `+` or `=`, which must be percent-encoded (`parseSmtpUrl` decodes them) and
# which a hand-built URL gets wrong silently. `smtps://…:465` is TLS from the
# first byte. SES_SMTP_HOST overrides the region's endpoint; the default is the
# owner's choice of us-east-2 (2026-10-17: the AWS account allows no Tokyo).
#
# The merge runs on a copy, and only the new `SMTP_URL` line is spliced into
# the committed file, so its diff is one line and every other key's ciphertext
# is byte-identical — checked before the file is touched.
if [[ $MODE == --smtp-url ]]; then
  [[ -t 0 ]] || die '--smtp-url reads the credentials from a terminal: run it with ssh -t.'
  require_cmd python3 awk
  file="$(sealed_path "$NS" jeiger-notification-worker)"
  [[ -s $file ]] || die "${file} does not exist; this mode adds to the Secret the secrets mode sealed."
  smtp_host="${SES_SMTP_HOST:-email-smtp.us-east-2.amazonaws.com}"
  [[ $smtp_host =~ ^email-smtp\.[a-z]{2}(-[a-z]+)+-[0-9]\.amazonaws\.com$ ]] ||
    die "SES_SMTP_HOST=${smtp_host} is not an SES SMTP endpoint (email-smtp.<region>.amazonaws.com)."

  read -rp "SES SMTP user name for ${ENV_NAME} (the CSV's 'SMTP user name', AKIA…): " smtp_user
  [[ $smtp_user =~ ^AKIA[A-Z0-9]{16}$ ]] ||
    die 'that is not an SES SMTP user name (AKIA and 16 more capitals or digits).'
  read -rsp 'SES SMTP password (not echoed): ' smtp_password
  printf '\n'
  [[ -n $smtp_password ]] || die 'no password given.'
  put "${WORK}/smtp-user" "$smtp_user"
  put "${WORK}/smtp-password" "$smtp_password"
  unset smtp_password

  # Percent-encode in python3, reading both values from the 0700 files (never
  # argv, which every account on the node can read in /proc), and prove the
  # URL decodes back to exactly what was typed before anything is sealed.
  python3 -I -c '
import sys
from urllib.parse import quote, unquote, urlsplit
user = open(sys.argv[1], encoding="utf-8").read()
password = open(sys.argv[2], encoding="utf-8").read()
url = "smtps://%s:%s@%s:465" % (quote(user, safe=""), quote(password, safe=""), sys.argv[3])
parts = urlsplit(url)
assert (parts.scheme, parts.hostname, parts.port) == ("smtps", sys.argv[3], 465), "shape"
assert unquote(parts.username) == user and unquote(parts.password) == password, "round trip"
open(sys.argv[4], "w", encoding="utf-8").write(url)
' "${WORK}/smtp-user" "${WORK}/smtp-password" "$smtp_host" "${WORK}/smtp-url" ||
    die 'could not build SMTP_URL from those values; nothing was sealed.'

  cp -- "$file" "${WORK}/merged.yaml"
  set +o pipefail # so a kubeseal failure is reported, not masked by kubectl's exit
  kubectl create secret generic jeiger-notification-worker \
    --namespace "$NS" --dry-run=client -o yaml \
    "--from-file=SMTP_URL=${WORK}/smtp-url" |
    kubeseal \
      --controller-namespace "$SEALED_SECRETS_NAMESPACE" \
      --controller-name sealed-secrets-controller \
      --namespace "$NS" \
      --scope strict \
      --format yaml \
      --merge-into "${WORK}/merged.yaml"
  set -o pipefail

  # The `encryptedData` entries of a sealed manifest, one `    KEY: value` line each.
  entries() { awk '/^  encryptedData:$/ { inside = 1; next } /^  [^ ]/ { inside = 0 } inside && /^    [A-Za-z0-9_.-]+: / { print }' "$1"; }
  new_line="$(entries "${WORK}/merged.yaml" | grep '^    SMTP_URL: ' || true)"
  [[ $(grep -c . <<<"$new_line") == 1 && $new_line =~ ^\ {4}SMTP_URL:\ Ag[A-Za-z0-9+/=]+$ ]] ||
    die 'the merged manifest has no single sealed SMTP_URL; the committed file is unchanged.'
  [[ "$(entries "$file" | grep -v '^    SMTP_URL: ')" == "$(entries "${WORK}/merged.yaml" | grep -v '^    SMTP_URL: ')" ]] ||
    die 'the merge changed another key; the committed file is unchanged.'

  # Splice: drop any previous SMTP_URL line and put the new one where kubeseal's
  # sorted order would, before the first key that sorts after it.
  NEW_LINE="$new_line" awk '
    /^  encryptedData:$/ { inside = 1; print; next }
    inside && /^  [^ ]/ { if (!done) print ENVIRON["NEW_LINE"]; done = 1; inside = 0 }
    inside && /^    SMTP_URL: / { next }
    inside && !done && /^    [A-Za-z0-9_.-]+: / {
      key = $1; sub(/:$/, "", key)
      if (key > "SMTP_URL") { print ENVIRON["NEW_LINE"]; done = 1 }
    }
    { print }
  ' "$file" >"${WORK}/spliced.yaml"
  [[ "$(entries "${WORK}/spliced.yaml")" == "$(entries "${WORK}/merged.yaml")" ]] ||
    die 'the spliced manifest does not match the merged one; the committed file is unchanged.'
  cat -- "${WORK}/spliced.yaml" >"$file"

  log "sealed SMTP_URL into ${file} (smtps, ${smtp_host}:465). Next:
  git diff -- ${file}      # one added (or changed) SMTP_URL line, nothing else
  a sealed-manifest PR for the prod operator's review; after the merge, from the merge commit:
  kubectl apply -f ${file}
  kubectl -n ${NS} rollout restart deployment/notification-worker"
  exit 0
fi

# --- --stripe -----------------------------------------------------------------
# TASK-191 (PRD §12 q1300): the real Stripe credentials — the secret key, both
# event destinations' signing secrets and the Connect client ID — MERGED into
# the Secrets the secrets mode sealed with placeholders. Every other key stays
# byte-identical: nothing is generated here, so GAME_SERVICE_TOKEN,
# NOTIFICATION_UNSUBSCRIBE_SECRET and `pii.key` cannot move.
#
#   jeiger-api-core              all four (the webhook routes live there)
#   jeiger-api-worker            the three STRIPE_SHARED (its schema requires them)
#   jeiger-notification-worker   the three STRIPE_SHARED (likewise)
#
# Each value is read at a hidden prompt, checked for its shape (a publishable
# `pk_` key, or a value pasted into the wrong prompt, is refused), written to
# the 0700 directory and sealed `--from-file`. Each committed file is first held
# to the cluster: every key it seals must have the ciphertext the live
# SealedSecret has, so a merge never lands a stale file over a newer Secret.
# Then the same merge-and-splice as --smtp-url, on copies; the committed files
# are written only once all three have passed every check. A rerun rotates
# exactly these keys.
if [[ $MODE == --stripe ]]; then
  [[ -t 0 ]] || die '--stripe reads the credentials from a terminal: run it with ssh -t.'
  require_cmd awk cmp
  readonly STRIPE_TARGETS=(jeiger-api-core jeiger-api-worker jeiger-notification-worker)
  readonly STRIPE_SHARED=(STRIPE_SECRET_KEY STRIPE_WEBHOOK_SECRET STRIPE_CONNECT_CLIENT_ID)
  readonly STRIPE_CORE_ONLY=(STRIPE_CONNECT_WEBHOOK_SECRET)
  # What each answer must look like: secret and restricted keys only, as
  # stripe.client.ts's SECRET_KEY_SHAPE. The two `whsec_` are told apart only
  # by the dashboard, so the prompts name the destination.
  declare -A STRIPE_SHAPE=(
    [STRIPE_SECRET_KEY]='^(sk|rk)_(test|live)_[0-9A-Za-z]{16,}$'
    [STRIPE_WEBHOOK_SECRET]='^whsec_[0-9A-Za-z]{16,}$'
    [STRIPE_CONNECT_WEBHOOK_SECRET]='^whsec_[0-9A-Za-z]{16,}$'
    [STRIPE_CONNECT_CLIENT_ID]='^ca_[0-9A-Za-z]{16,}$'
  )
  declare -A STRIPE_PROMPT=(
    [STRIPE_SECRET_KEY]='Developers > API keys > Secret key (sk_... or rk_...)'
    [STRIPE_WEBHOOK_SECRET]='the "Your account" destination'"'"'s signing secret (whsec_...)'
    [STRIPE_CONNECT_WEBHOOK_SECRET]='the "Connected accounts" destination'"'"'s signing secret (whsec_...)'
    [STRIPE_CONNECT_CLIENT_ID]='Settings > Connect > Onboarding options > OAuth client ID (ca_...)'
  )
  for name in "${STRIPE_TARGETS[@]}"; do
    [[ -s $(sealed_path "$NS" "$name") ]] ||
      die "$(sealed_path "$NS" "$name") does not exist; this mode adds to the Secrets the secrets mode sealed."
  done

  # 1. The committed files are what the cluster runs.
  for name in "${STRIPE_TARGETS[@]}"; do
    held_to_cluster "$name"
  done

  # 2. The values, at hidden prompts.
  log "Stripe credentials for ${ENV_NAME}: reveal each in the dashboard and paste it; nothing is echoed"
  for key in "${STRIPE_SHARED[@]}" "${STRIPE_CORE_ONLY[@]}"; do
    read -rsp "${key}, ${STRIPE_PROMPT[$key]}: " value
    printf '\n'
    [[ $value =~ ${STRIPE_SHAPE[$key]} ]] ||
      die "that is not shaped like ${key} (${STRIPE_SHAPE[$key]}); nothing was sealed."
    put "${WORK}/${key}" "$value"
  done
  unset value
  # The two destinations' secrets are different objects in Stripe; the same
  # value twice is one destination pasted twice.
  ! cmp -s "${WORK}/STRIPE_WEBHOOK_SECRET" "${WORK}/STRIPE_CONNECT_WEBHOOK_SECRET" ||
    die 'the two signing secrets are identical, and each destination has its own; nothing was sealed.'

  # 3. Merge, check and splice each Secret, on copies.
  for name in "${STRIPE_TARGETS[@]}"; do
    file="$(sealed_path "$NS" "$name")"
    keys=("${STRIPE_SHARED[@]}")
    [[ $name == jeiger-api-core ]] && keys+=("${STRIPE_CORE_ONLY[@]}")
    from=()
    for key in "${keys[@]}"; do from+=("--from-file=${key}=${WORK}/${key}"); done

    cp -- "$file" "${WORK}/${name}.merged.yaml"
    set +o pipefail # so a kubeseal failure is reported, not masked by kubectl's exit
    kubectl create secret generic "$name" --namespace "$NS" --dry-run=client -o yaml "${from[@]}" |
      kubeseal --controller-namespace "$SEALED_SECRETS_NAMESPACE" --controller-name sealed-secrets-controller --namespace "$NS" --scope strict --format yaml --merge-into "${WORK}/${name}.merged.yaml"
    set -o pipefail

    pattern="^    ($(IFS='|' && printf '%s' "${keys[*]}")): "
    sealed_entries "${WORK}/${name}.merged.yaml" | grep -E "$pattern" >"${WORK}/${name}.new" || true
    for key in "${keys[@]}"; do
      [[ $(grep -cE "^    ${key}: Ag[A-Za-z0-9+/=]+$" "${WORK}/${name}.new") == 1 ]] ||
        die "the merged ${name} has no single sealed ${key}; the committed files are unchanged."
    done
    [[ $(grep -c . "${WORK}/${name}.new") == "${#keys[@]}" ]] ||
      die "the merged ${name} has more Stripe lines than keys; the committed files are unchanged."
    [[ "$(sealed_entries "$file" | grep -Ev "$pattern")" == "$(sealed_entries "${WORK}/${name}.merged.yaml" | grep -Ev "$pattern")" ]] ||
      die "the merge changed another key of ${name}; the committed files are unchanged."

    # Splice: drop the old lines of these keys and put each new one where
    # kubeseal's sorted order would, before the first key that sorts after it.
    LC_ALL=C awk -v newfile="${WORK}/${name}.new" '
      BEGIN {
        while ((getline line < newfile) > 0) {
          n++; add[n] = line; k = line; sub(/^ +/, "", k); sub(/:.*/, "", k); key[n] = k; drop[k] = 1
        }
        i = 1
      }
      /^  encryptedData:$/ { inside = 1; print; next }
      inside && /^  [^ ]/ { while (i <= n) print add[i++]; inside = 0 }
      inside && /^    [A-Za-z0-9_.-]+: / {
        k = $1; sub(/:$/, "", k)
        if (k in drop) next
        while (i <= n && key[i] < k) print add[i++]
      }
      { print }
      END { if (inside) while (i <= n) print add[i++] }
    ' "$file" >"${WORK}/${name}.spliced.yaml"
    [[ "$(sealed_entries "${WORK}/${name}.spliced.yaml")" == "$(sealed_entries "${WORK}/${name}.merged.yaml")" ]] ||
      die "the spliced ${name} does not match the merged one; the committed files are unchanged."
  done

  # 4. Only now, all three committed files (`cat >` keeps each inode and owner).
  for name in "${STRIPE_TARGETS[@]}"; do
    cat -- "${WORK}/${name}.spliced.yaml" >"$(sealed_path "$NS" "$name")"
  done

  mode_word='test'
  grep -qE '^(sk|rk)_live_' "${WORK}/STRIPE_SECRET_KEY" && mode_word='LIVE'
  log "sealed Stripe ${mode_word}-mode credentials into ${STRIPE_TARGETS[*]} (${NS}). Next:
  git diff -- ${OUT_DIR}/${NS}/   # api-core 4 Stripe lines (the first run adds STRIPE_CONNECT_WEBHOOK_SECRET), each worker 3, nothing else
  a sealed-manifest PR for the prod operator's review; after the merge, from the merge commit:
  kubectl apply -f <each of the three files>
  kubectl -n ${NS} rollout restart deployment/api-core deployment/api-worker deployment/notification-worker"
  exit 0
fi

# --- --telnyx -----------------------------------------------------------------
# TASK-111 (ADR-175, PRD §12 q1221): Telnyx SMS and voice, MERGED into the
# Secrets the secrets mode sealed — which hold no SMS credential at all, since
# every TELNYX_* is optional and an environment runs with SMS unavailable. The
# --stripe procedure, for these keys:
#
#   jeiger-api-core, jeiger-api-worker   TELNYX_SMS + TELNYX_VOICE (the webhooks,
#                                        the voice OTP, the receptionist and its
#                                        retention jobs)
#   jeiger-notification-worker           TELNYX_SMS (it only sends texts)
#
# Each value is read at a hidden prompt (never echoed, never an argument),
# checked for its shape, written to the 0700 directory and sealed --from-file.
# TELNYX_SMS and TELNYX_PUBLIC_KEY must be answered; a voice key answered with
# Enter is left out, and that capability stays unavailable. Each committed file
# is first held to the cluster, then merged on a copy; the committed files are
# written only once all three have passed every check. A rerun rotates exactly
# the keys it was given.
if [[ $MODE == --telnyx ]]; then
  [[ -t 0 ]] || die '--telnyx reads the credentials from a terminal: run it with ssh -t.'
  require_cmd awk
  readonly TELNYX_TARGETS=(jeiger-api-core jeiger-api-worker jeiger-notification-worker)
  readonly TELNYX_SMS=(TELNYX_API_KEY TELNYX_MESSAGING_PROFILE_ID)
  readonly TELNYX_VOICE=(TELNYX_PUBLIC_KEY TELNYX_VOICE_CONNECTION_ID TELNYX_VOICE_FROM_NUMBER
    TELNYX_ACCOUNT_SID TELNYX_OUTBOUND_VOICE_PROFILE_ID TELNYX_VOICE_WEBHOOK_BASE_URL)
  readonly TELNYX_REQUIRED=' TELNYX_API_KEY TELNYX_MESSAGING_PROFILE_ID TELNYX_PUBLIC_KEY '
  # What each answer must look like — env.schema.ts's own shapes where it has
  # one; Telnyx documents no API key format, so that one is only "printable, no
  # space, not short". A value pasted into the wrong prompt is refused.
  declare -A TELNYX_SHAPE=(
    [TELNYX_API_KEY]='^[!-~]{20,}$'
    [TELNYX_MESSAGING_PROFILE_ID]='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    [TELNYX_PUBLIC_KEY]='^[A-Za-z0-9+/]{43}=$'
    [TELNYX_VOICE_CONNECTION_ID]='^[0-9]{1,32}$'
    [TELNYX_VOICE_FROM_NUMBER]='^\+[1-9][0-9]{1,14}$'
    [TELNYX_ACCOUNT_SID]='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    [TELNYX_OUTBOUND_VOICE_PROFILE_ID]='^[0-9A-Za-z-]{1,64}$'
    [TELNYX_VOICE_WEBHOOK_BASE_URL]='^https://[a-z0-9.-]+/api/v1/webhooks/voice/telnyx$'
  )
  declare -A TELNYX_PROMPT=(
    [TELNYX_API_KEY]='Mission Control > API Keys (v2)'
    [TELNYX_MESSAGING_PROFILE_ID]='Messaging > the profile'"'"'s ID (a UUID)'
    [TELNYX_PUBLIC_KEY]='Keys & Credentials > Public Key (base64, 44 characters)'
    [TELNYX_VOICE_CONNECTION_ID]='the voice OTP TeXML application'"'"'s ID (digits); Enter = no voice OTP'
    [TELNYX_VOICE_FROM_NUMBER]='its caller id (+E.164); Enter = no voice OTP'
    [TELNYX_ACCOUNT_SID]='the Telnyx account'"'"'s ID (a UUID, the AccountSid of a TeXML webhook); Enter = no voice OTP'
    [TELNYX_OUTBOUND_VOICE_PROFILE_ID]='Voice > Outbound Voice Profiles > the ID; Enter = no receptionist'
    [TELNYX_VOICE_WEBHOOK_BASE_URL]='https://<this environment'"'"'s API host>/api/v1/webhooks/voice/telnyx; Enter = no receptionist'
  )
  for name in "${TELNYX_TARGETS[@]}"; do
    [[ -s $(sealed_path "$NS" "$name") ]] ||
      die "$(sealed_path "$NS" "$name") does not exist; this mode adds to the Secrets the secrets mode sealed."
  done

  # The `encryptedData` entries of a sealed manifest, one `    KEY: value` line each.
  telnyx_entries() { awk '/^  encryptedData:$/ { inside = 1; next } /^  [^ ]/ { inside = 0 } inside && /^    [A-Za-z0-9_.-]+: / { print }' "$1"; }

  # 1. The committed files are what the cluster runs.
  for name in "${TELNYX_TARGETS[@]}"; do
    file="$(sealed_path "$NS" "$name")"
    while IFS= read -r line; do
      key="${line#    }"
      key="${key%%:*}"
      live="$(kube -n "$NS" get sealedsecret "$name" -o "jsonpath={.spec.encryptedData.${key}}")" ||
        die "could not read the live SealedSecret ${NS}/${name}; nothing was sealed."
      [[ "    ${key}: ${live}" == "$line" ]] ||
        die "${file}'s ${key} is not the ciphertext the cluster runs; nothing was sealed. Start from the commit the cluster was applied from."
    done < <(telnyx_entries "$file")
  done

  # 2. The values, at hidden prompts.
  log "Telnyx credentials for ${ENV_NAME} — ${ENV_NAME} values, never the other environment's; nothing is echoed"
  answered=()
  for key in "${TELNYX_SMS[@]}" "${TELNYX_VOICE[@]}"; do
    read -rsp "${key}, ${TELNYX_PROMPT[$key]}: " value
    printf '\n'
    if [[ -z $value && $TELNYX_REQUIRED != *" ${key} "* ]]; then
      skip "${key} not given; left out"
      continue
    fi
    [[ $value =~ ${TELNYX_SHAPE[$key]} ]] ||
      die "that is not shaped like ${key} (${TELNYX_SHAPE[$key]}); nothing was sealed."
    put "${WORK}/${key}" "$value"
    answered+=("$key")
  done
  unset value
  # The voice OTP needs both of its keys, the receptionist both of its own.
  for pair in 'TELNYX_VOICE_CONNECTION_ID TELNYX_VOICE_FROM_NUMBER' \
    'TELNYX_OUTBOUND_VOICE_PROFILE_ID TELNYX_VOICE_WEBHOOK_BASE_URL'; do
    read -r first second <<<"$pair"
    if [[ -e ${WORK}/${first} && ! -e ${WORK}/${second} ]] || [[ ! -e ${WORK}/${first} && -e ${WORK}/${second} ]]; then
      die "${first} and ${second} go together; give both or neither. Nothing was sealed."
    fi
  done
  # The voice OTP is placed through the account's Calls endpoint (TASK-111c), so
  # a voice pair sealed without the account would leave it unavailable. The
  # account alone is fine: it completes a pair already sealed.
  [[ -e ${WORK}/TELNYX_VOICE_CONNECTION_ID && ! -e ${WORK}/TELNYX_ACCOUNT_SID ]] &&
    die "TELNYX_VOICE_CONNECTION_ID needs TELNYX_ACCOUNT_SID in the same run; the voice OTP is placed through the account. Nothing was sealed."

  # 3. Merge, check and splice each Secret, on copies.
  for name in "${TELNYX_TARGETS[@]}"; do
    file="$(sealed_path "$NS" "$name")"
    wanted=("${TELNYX_SMS[@]}")
    [[ $name == jeiger-notification-worker ]] || wanted+=("${TELNYX_VOICE[@]}")
    keys=()
    for key in "${wanted[@]}"; do [[ -e ${WORK}/${key} ]] && keys+=("$key"); done
    from=()
    for key in "${keys[@]}"; do from+=("--from-file=${key}=${WORK}/${key}"); done

    cp -- "$file" "${WORK}/${name}.merged.yaml"
    set +o pipefail # so a kubeseal failure is reported, not masked by kubectl's exit
    kubectl create secret generic "$name" --namespace "$NS" --dry-run=client -o yaml "${from[@]}" |
      kubeseal --controller-namespace "$SEALED_SECRETS_NAMESPACE" --controller-name sealed-secrets-controller --namespace "$NS" --scope strict --format yaml --merge-into "${WORK}/${name}.merged.yaml"
    set -o pipefail

    pattern="^    ($(IFS='|' && printf '%s' "${keys[*]}")): "
    telnyx_entries "${WORK}/${name}.merged.yaml" | grep -E "$pattern" >"${WORK}/${name}.new" || true
    for key in "${keys[@]}"; do
      [[ $(grep -cE "^    ${key}: Ag[A-Za-z0-9+/=]+$" "${WORK}/${name}.new") == 1 ]] ||
        die "the merged ${name} has no single sealed ${key}; the committed files are unchanged."
    done
    [[ $(grep -c . "${WORK}/${name}.new") == "${#keys[@]}" ]] ||
      die "the merged ${name} has more Telnyx lines than keys; the committed files are unchanged."
    [[ "$(telnyx_entries "$file" | grep -Ev "$pattern")" == "$(telnyx_entries "${WORK}/${name}.merged.yaml" | grep -Ev "$pattern")" ]] ||
      die "the merge changed another key of ${name}; the committed files are unchanged."

    # Splice: drop the old lines of these keys and put each new one where
    # kubeseal's sorted order would, before the first key that sorts after it.
    LC_ALL=C awk -v newfile="${WORK}/${name}.new" '
      BEGIN {
        while ((getline line < newfile) > 0) {
          n++; add[n] = line; k = line; sub(/^ +/, "", k); sub(/:.*/, "", k); key[n] = k; drop[k] = 1
        }
        i = 1
      }
      /^  encryptedData:$/ { inside = 1; print; next }
      inside && /^  [^ ]/ { while (i <= n) print add[i++]; inside = 0 }
      inside && /^    [A-Za-z0-9_.-]+: / {
        k = $1; sub(/:$/, "", k)
        if (k in drop) next
        while (i <= n && key[i] < k) print add[i++]
      }
      { print }
      END { if (inside) while (i <= n) print add[i++] }
    ' "$file" >"${WORK}/${name}.spliced.yaml"
    [[ "$(telnyx_entries "${WORK}/${name}.spliced.yaml")" == "$(telnyx_entries "${WORK}/${name}.merged.yaml")" ]] ||
      die "the spliced ${name} does not match the merged one; the committed files are unchanged."
  done

  # 4. Only now, all three committed files (`cat >` keeps each inode and owner).
  for name in "${TELNYX_TARGETS[@]}"; do
    cat -- "${WORK}/${name}.spliced.yaml" >"$(sealed_path "$NS" "$name")"
  done

  log "sealed ${answered[*]} into ${TELNYX_TARGETS[*]} (${NS}); notification-worker gets ${TELNYX_SMS[*]} only. Next:
  git diff -- ${OUT_DIR}/${NS}/   # only TELNYX_* lines added or changed, nothing else
  a sealed-manifest PR for the prod operator's review; after the merge, from the merge commit:
  kubectl apply -f <each of the three files>
  kubectl -n ${NS} rollout restart deployment/api-core deployment/api-worker deployment/notification-worker"
  exit 0
fi

# --- --canva-secret -----------------------------------------------------------
# TASK-177 (PRD §12 q1269, q1286): the Canva Connect app's client secret, as
# `CANVA_CLIENT_SECRET`, MERGED into api-core's existing SealedSecret — the one
# deployable that does Canva's token calls. The secrets mode never seals it:
# absent, Design with Canva reports unavailable.
#
# The value is typed at a hidden prompt, twice (a typo in a value nobody can
# see would only show as a refused connection), and reaches kubectl through
# a pipe (`printf` is a builtin, so it is in no process's argv) — never an
# argument, never echoed, never in history, never written to disk: only its
# sealed ciphertext is. First the committed file is held to the cluster
# (held_to_cluster, --stripe's check): a key whose ciphertext differs from the
# live SealedSecret's refuses, and nothing is sealed. Then the merge is the
# --smtp-url mode's: on a copy, only the new line spliced in, every other key's
# ciphertext checked byte-identical first.
if [[ $MODE == --canva-secret ]]; then
  [[ -t 0 ]] || die '--canva-secret reads the secret from a terminal: run it with ssh -t.'
  require_cmd awk
  file="$(sealed_path "$NS" jeiger-api-core)"
  [[ -s $file ]] || die "${file} does not exist; this mode adds to the Secret the secrets mode sealed."
  # The committed file is what the cluster runs, key by key, before anything is
  # asked: a stale checkout would otherwise roll another key back (--stripe's check).
  held_to_cluster jeiger-api-core

  read -rsp "Canva client secret for ${ENV_NAME} (the developer portal's; not echoed): " canva_secret
  printf '\n'
  read -rsp 'The same again (not echoed): ' canva_again
  printf '\n'
  [[ -n $canva_secret ]] || die 'no secret given.'
  [[ $canva_secret == "$canva_again" ]] || die 'the two did not match; nothing was sealed.'
  [[ $canva_secret =~ ^[[:graph:]]{16,512}$ ]] ||
    die 'that does not look like a client secret (16–512 printable characters, no spaces).'
  unset canva_again

  cp -- "$file" "${WORK}/merged.yaml"
  # Any failure in the pipe (kubectl's included) leaves no sealed line, which
  # the check below refuses before the committed file is touched.
  set +o pipefail
  printf '%s' "$canva_secret" |
    kubectl create secret generic jeiger-api-core \
      --namespace "$NS" --dry-run=client -o yaml \
      --from-file=CANVA_CLIENT_SECRET=/dev/stdin |
    kubeseal \
      --controller-namespace "$SEALED_SECRETS_NAMESPACE" \
      --controller-name sealed-secrets-controller \
      --namespace "$NS" \
      --scope strict \
      --format yaml \
      --merge-into "${WORK}/merged.yaml"
  set -o pipefail
  unset canva_secret

  new_line="$(sealed_entries "${WORK}/merged.yaml" | grep '^    CANVA_CLIENT_SECRET: ' || true)"
  [[ $(grep -c . <<<"$new_line") == 1 && $new_line =~ ^\ {4}CANVA_CLIENT_SECRET:\ Ag[A-Za-z0-9+/=]+$ ]] ||
    die 'the merged manifest has no single sealed CANVA_CLIENT_SECRET; the committed file is unchanged.'
  [[ "$(sealed_entries "$file" | grep -v '^    CANVA_CLIENT_SECRET: ')" == "$(sealed_entries "${WORK}/merged.yaml" | grep -v '^    CANVA_CLIENT_SECRET: ')" ]] ||
    die 'the merge changed another key; the committed file is unchanged.'

  # Splice: drop any previous CANVA_CLIENT_SECRET line and put the new one where
  # kubeseal's sorted order would, before the first key that sorts after it.
  NEW_LINE="$new_line" awk '
    /^  encryptedData:$/ { inside = 1; print; next }
    inside && /^  [^ ]/ { if (!done) print ENVIRON["NEW_LINE"]; done = 1; inside = 0 }
    inside && /^    CANVA_CLIENT_SECRET: / { next }
    inside && !done && /^    [A-Za-z0-9_.-]+: / {
      key = $1; sub(/:$/, "", key)
      if (key > "CANVA_CLIENT_SECRET") { print ENVIRON["NEW_LINE"]; done = 1 }
    }
    { print }
  ' "$file" >"${WORK}/spliced.yaml"
  [[ "$(sealed_entries "${WORK}/spliced.yaml")" == "$(sealed_entries "${WORK}/merged.yaml")" ]] ||
    die 'the spliced manifest does not match the merged one; the committed file is unchanged.'
  cat -- "${WORK}/spliced.yaml" >"$file"

  log "sealed CANVA_CLIENT_SECRET into ${file}. Next:
  git diff -- ${file}      # one added (or changed) CANVA_CLIENT_SECRET line, nothing else
  a sealed-manifest PR for the prod operator's review; after the merge, from the merge commit:
  kubectl apply -f ${file}
  kubectl -n ${NS} rollout restart deployment/api-core"
  exit 0
fi

# --- --google-oauth -----------------------------------------------------------
# TASK-225 (AUTH-1): the Google OAuth client's secret, as
# `GOOGLE_OAUTH_CLIENT_SECRET`, MERGED into api-core's existing SealedSecret — the
# one deployable that exchanges the sign-in code. The secrets mode never seals it:
# absent, `GET /auth/oauth/providers` leaves Google out and no button is drawn.
# A copy of --canva-secret with the key renamed; every check is the same.
#
# The value is typed at a hidden prompt, twice (a typo in a value nobody can
# see would only show as a refused connection), and reaches kubectl through
# a pipe (`printf` is a builtin, so it is in no process's argv) — never an
# argument, never echoed, never in history, never written to disk: only its
# sealed ciphertext is. First the committed file is held to the cluster
# (held_to_cluster, --stripe's check): a key whose ciphertext differs from the
# live SealedSecret's refuses, and nothing is sealed. Then the merge is the
# --smtp-url mode's: on a copy, only the new line spliced in, every other key's
# ciphertext checked byte-identical first.
if [[ $MODE == --google-oauth ]]; then
  [[ -t 0 ]] || die '--google-oauth reads the secret from a terminal: run it with ssh -t.'
  require_cmd awk
  file="$(sealed_path "$NS" jeiger-api-core)"
  [[ -s $file ]] || die "${file} does not exist; this mode adds to the Secret the secrets mode sealed."
  # The committed file is what the cluster runs, key by key, before anything is
  # asked: a stale checkout would otherwise roll another key back (--stripe's check).
  held_to_cluster jeiger-api-core

  read -rsp "Google OAuth client secret for ${ENV_NAME} (Cloud Console > Credentials; not echoed): " google_secret
  printf '\n'
  read -rsp 'The same again (not echoed): ' google_again
  printf '\n'
  [[ -n $google_secret ]] || die 'no secret given.'
  [[ $google_secret == "$google_again" ]] || die 'the two did not match; nothing was sealed.'
  [[ $google_secret =~ ^[[:graph:]]{16,512}$ ]] ||
    die 'that does not look like a client secret (16–512 printable characters, no spaces).'
  unset google_again

  cp -- "$file" "${WORK}/merged.yaml"
  # Any failure in the pipe (kubectl's included) leaves no sealed line, which
  # the check below refuses before the committed file is touched.
  set +o pipefail
  printf '%s' "$google_secret" |
    kubectl create secret generic jeiger-api-core \
      --namespace "$NS" --dry-run=client -o yaml \
      --from-file=GOOGLE_OAUTH_CLIENT_SECRET=/dev/stdin |
    kubeseal \
      --controller-namespace "$SEALED_SECRETS_NAMESPACE" \
      --controller-name sealed-secrets-controller \
      --namespace "$NS" \
      --scope strict \
      --format yaml \
      --merge-into "${WORK}/merged.yaml"
  set -o pipefail
  unset google_secret

  new_line="$(sealed_entries "${WORK}/merged.yaml" | grep '^    GOOGLE_OAUTH_CLIENT_SECRET: ' || true)"
  [[ $(grep -c . <<<"$new_line") == 1 && $new_line =~ ^\ {4}GOOGLE_OAUTH_CLIENT_SECRET:\ Ag[A-Za-z0-9+/=]+$ ]] ||
    die 'the merged manifest has no single sealed GOOGLE_OAUTH_CLIENT_SECRET; the committed file is unchanged.'
  [[ "$(sealed_entries "$file" | grep -v '^    GOOGLE_OAUTH_CLIENT_SECRET: ')" == "$(sealed_entries "${WORK}/merged.yaml" | grep -v '^    GOOGLE_OAUTH_CLIENT_SECRET: ')" ]] ||
    die 'the merge changed another key; the committed file is unchanged.'

  # Splice: drop any previous GOOGLE_OAUTH_CLIENT_SECRET line and put the new one where
  # kubeseal's sorted order would, before the first key that sorts after it.
  NEW_LINE="$new_line" awk '
    /^  encryptedData:$/ { inside = 1; print; next }
    inside && /^  [^ ]/ { if (!done) print ENVIRON["NEW_LINE"]; done = 1; inside = 0 }
    inside && /^    GOOGLE_OAUTH_CLIENT_SECRET: / { next }
    inside && !done && /^    [A-Za-z0-9_.-]+: / {
      key = $1; sub(/:$/, "", key)
      if (key > "GOOGLE_OAUTH_CLIENT_SECRET") { print ENVIRON["NEW_LINE"]; done = 1 }
    }
    { print }
  ' "$file" >"${WORK}/spliced.yaml"
  [[ "$(sealed_entries "${WORK}/spliced.yaml")" == "$(sealed_entries "${WORK}/merged.yaml")" ]] ||
    die 'the spliced manifest does not match the merged one; the committed file is unchanged.'
  cat -- "${WORK}/spliced.yaml" >"$file"

  log "sealed GOOGLE_OAUTH_CLIENT_SECRET into ${file}. Next:
  git diff -- ${file}      # one added (or changed) GOOGLE_OAUTH_CLIENT_SECRET line, nothing else
  commit that one file to main, then:
  kubectl apply -f ${file}
  kubectl -n ${NS} rollout restart deployment/api-core"
  exit 0
fi

# --- Everything is checked before anything is sealed ---------------------------
readonly APP_SECRETS=(jeiger-api-core jeiger-api-worker jeiger-notification-worker
  jeiger-indexer jeiger-colyseus jeiger-web-consumer jeiger-web-business
  jeiger-web-admin jeiger-key-material)
for name in "${APP_SECRETS[@]}"; do
  [[ ! -e $(sealed_path "$NS" "$name") ]] ||
    die "$(sealed_path "$NS" "$name") already exists. This script never rotates; see the header."
done
[[ ! -e $(sealed_path keda "jeiger-redis-${ENV_NAME}") ]] ||
  die "$(sealed_path keda "jeiger-redis-${ENV_NAME}") already exists."

# The store passwords, out of the live data plane (SECRETS.md, "pw").
# pw <secret> <key> <file>
pw() {
  kube -n "$DATA_NS" get secret "$1" -o "jsonpath={.data['$2']}" | base64 -d >"$3"
  [[ -s $3 ]] || die "${DATA_NS}/$1 has no $2 — is the data plane up? (infra/k8s/data/02-deploy.sh ${ENV_NAME})"
}
pw pg-jeiger-api password "${WORK}/pg-api"
pw pg-jeiger-worker password "${WORK}/pg-worker"
pw pg-jeiger-indexer password "${WORK}/pg-indexer"
pw cassandra-credentials API_PASSWORD "${WORK}/ca-api"
pw cassandra-credentials WORKER_PASSWORD "${WORK}/ca-worker"
pw cassandra-credentials INDEXER_PASSWORD "${WORK}/ca-indexer"
pw redis-credentials REDIS_PASSWORD "${WORK}/redis"
pw opensearch-credentials API_PASSWORD "${WORK}/os-api"
pw opensearch-credentials INDEXER_PASSWORD "${WORK}/os-indexer"
pw media-object-credentials S3_ACCESS_KEY_ID "${WORK}/s3-id"
pw media-object-credentials S3_SECRET_ACCESS_KEY "${WORK}/s3-key"

readonly PG_HOST="pg-jeiger-rw.${DATA_NS}.svc.cluster.local:5432"
readonly REDIS_HOST="redis.${DATA_NS}.svc.cluster.local:6379"
# url <file> <role> <password file> — a DATABASE_URL. The generated passwords
# are [A-Za-z0-9] (seal-secrets.sh's gen), so nothing needs percent-encoding.
url() { put "$1" "postgresql://$2:$(cat "$3")@${PG_HOST}/jeiger"; }
url "${WORK}/db-api" jeiger_api "${WORK}/pg-api"
url "${WORK}/db-worker" jeiger_worker "${WORK}/pg-worker"
url "${WORK}/db-indexer" jeiger_indexer "${WORK}/pg-indexer"
put "${WORK}/redis-url" "redis://:$(cat "${WORK}/redis")@${REDIS_HOST}"

# Generated once, sealed into every Secret that must agree (the header).
hex32 "${WORK}/game-token"
hex32 "${WORK}/cms-secret"
hex32 "${WORK}/unsubscribe"
for app in consumer business admin; do hex32 "${WORK}/csrf-${app}"; done

# Third-party credentials, at hidden prompts.
# Only an identifier may be sealed as a known string (the header);
# seal-app-secrets.test.ts holds every *SECRET*, *TOKEN* and *KEY* out of it.
IDENTIFIERS=' STRIPE_CONNECT_CLIENT_ID '
# A secret whose reader names its own "absent" value is sealed as that value:
# the API answers 503 for it (stripe.client.ts PLACEHOLDER_KEYS, the webhook
# controller's PLACEHOLDER_SECRET) instead of a 401 from Stripe that reads like
# an outage. The code refuses it, so knowing it signs nothing — the test holds
# each value here to the constant its reader refuses.
declare -A ABSENT=([STRIPE_SECRET_KEY]='sk_test_replace_me' [STRIPE_WEBHOOK_SECRET]='whsec_replace_me')
PLACEHOLDERS=()
ask() {
  local key="$1" value=''
  if [[ -t 0 ]]; then
    read -rsp "${key} (${ENV_NAME}; not echoed; Enter = not configured yet): " value
    printf '\n'
  fi
  if [[ -n $value ]]; then
    put "${WORK}/${key}" "$value"
    return
  fi
  PLACEHOLDERS+=("$key")
  if [[ $IDENTIFIERS == *" ${key} "* ]]; then
    put "${WORK}/${key}" 'not-configured'
  elif [[ -n ${ABSENT[$key]-} ]]; then
    put "${WORK}/${key}" "${ABSENT[$key]}"
  else
    hex32 "${WORK}/${key}"
  fi
}
log "third-party credentials for ${ENV_NAME} — ${ENV_NAME} values, never the other environment's"
for key in STRIPE_SECRET_KEY STRIPE_WEBHOOK_SECRET STRIPE_CONNECT_CLIENT_ID; do
  ask "$key"
done
providers=()
for key in STRIPE_SECRET_KEY STRIPE_WEBHOOK_SECRET STRIPE_CONNECT_CLIENT_ID; do
  providers+=("${key}=${WORK}/${key}")
done

# --- 1. Per-deployable Secrets (SECRETS.md §1) ---------------------------------
seal "$NS" jeiger-api-core \
  "DATABASE_URL=${WORK}/db-api" "CASSANDRA_PASSWORD=${WORK}/ca-api" \
  "REDIS_URL=${WORK}/redis-url" "OPENSEARCH_PASSWORD=${WORK}/os-api" \
  "S3_ACCESS_KEY_ID=${WORK}/s3-id" "S3_SECRET_ACCESS_KEY=${WORK}/s3-key" \
  "${providers[@]}" \
  "NOTIFICATION_UNSUBSCRIBE_SECRET=${WORK}/unsubscribe" \
  "GAME_SERVICE_TOKEN=${WORK}/game-token"

seal "$NS" jeiger-api-worker \
  "DATABASE_URL=${WORK}/db-worker" "CASSANDRA_PASSWORD=${WORK}/ca-worker" \
  "REDIS_URL=${WORK}/redis-url" "OPENSEARCH_PASSWORD=${WORK}/os-api" \
  "S3_ACCESS_KEY_ID=${WORK}/s3-id" "S3_SECRET_ACCESS_KEY=${WORK}/s3-key" \
  "${providers[@]}" \
  "NOTIFICATION_UNSUBSCRIBE_SECRET=${WORK}/unsubscribe" \
  "CMS_REVALIDATE_SECRET=${WORK}/cms-secret"

seal "$NS" jeiger-notification-worker \
  "DATABASE_URL=${WORK}/db-worker" "CASSANDRA_PASSWORD=${WORK}/ca-worker" \
  "REDIS_URL=${WORK}/redis-url" \
  "S3_ACCESS_KEY_ID=${WORK}/s3-id" "S3_SECRET_ACCESS_KEY=${WORK}/s3-key" \
  "${providers[@]}" \
  "NOTIFICATION_UNSUBSCRIBE_SECRET=${WORK}/unsubscribe"

# The media credential too: the chart's `indexer.secretKeys` names both S3 keys,
# and SECRETS.md's four-value recipe predated that — a Secret built from the
# document alone would have been a `CreateContainerConfigError` on the first
# release (TASK-096b, 2026-10-12).
seal "$NS" jeiger-indexer \
  "DATABASE_URL=${WORK}/db-indexer" "CASSANDRA_PASSWORD=${WORK}/ca-indexer" \
  "REDIS_URL=${WORK}/redis-url" "OPENSEARCH_PASSWORD=${WORK}/os-indexer" \
  "S3_ACCESS_KEY_ID=${WORK}/s3-id" "S3_SECRET_ACCESS_KEY=${WORK}/s3-key"

seal "$NS" jeiger-colyseus \
  "REDIS_URL=${WORK}/redis-url" "GAME_SERVICE_TOKEN=${WORK}/game-token"

seal "$NS" jeiger-web-consumer \
  "CSRF_SECRET=${WORK}/csrf-consumer" "CMS_REVALIDATE_SECRET=${WORK}/cms-secret"
seal "$NS" jeiger-web-business "CSRF_SECRET=${WORK}/csrf-business"
seal "$NS" jeiger-web-admin "CSRF_SECRET=${WORK}/csrf-admin"

# --- 2. Key material (SECRETS.md §2) — files, generated here, never kept -------
openssl genpkey -algorithm ed25519 -out "${WORK}/jwt.key" 2>/dev/null
openssl pkey -in "${WORK}/jwt.key" -pubout -out "${WORK}/jwt.pub"
openssl rand -out "${WORK}/pii.key" 32
seal "$NS" jeiger-key-material \
  "jwt.key=${WORK}/jwt.key" "jwt.pub=${WORK}/jwt.pub" "pii.key=${WORK}/pii.key"

# --- 3. The KEDA Redis password, in `keda` (SECRETS.md §3) ---------------------
seal keda "jeiger-redis-${ENV_NAME}" "REDIS_PASSWORD=${WORK}/redis"

# --- The staging seed secret (SECRETS.md, `jeiger-staging-seed`) ---------------
if [[ $ENV_NAME == staging ]]; then
  if [[ -e $(sealed_path "$NS" jeiger-staging-seed) ]]; then
    skip "jeiger-staging-seed already sealed; kept (re-sealing would re-password nothing, see SECRETS.md)"
  else
    openssl rand -base64 32 | tr -d '\n' >"${WORK}/staging-seed"
    seal "$NS" jeiger-staging-seed "STAGING_SEED_SECRET=${WORK}/staging-seed"
  fi
fi

if ((${#PLACEHOLDERS[@]} > 0)); then
  warn "not answered: ${PLACEHOLDERS[*]} — identifiers sealed as 'not-configured', the Stripe secrets as the API's own refused placeholders, the rest as an unknown random value; payments fail until sealed for real (SMS: --telnyx)"
fi
log "done. Next:
  --ghcr-pull (asks for the token), then apply:
  kubectl apply -f ${OUT_DIR}/${NS}/ -f $(sealed_path keda "jeiger-redis-${ENV_NAME}")"
