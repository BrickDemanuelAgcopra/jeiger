#!/usr/bin/env bash
# The eight per-deployable Secrets this chart READS and never creates.
#
#   infra/release/local/fleet-secrets.sh            # create/update all eight
#   infra/release/local/fleet-secrets.sh --delete   # remove them again
#
# P41b · TASK-041b. `infra/helm/jeiger/docs/SECRETS.md` is the real recipe — a
# SealedSecret per deployable, produced once by an operator with `kubeseal`. This
# is the rehearsal's stand-in for it, and it exists because the P39 overlay
# deployed ONE deployable and therefore needed ONE Secret: bringing the other
# seven up means seven more, and doing that by hand is seven chances to give a
# worker `api-core`'s DATABASE_URL and never notice.
#
# ## It reads the CHART for the key list, not a list of its own
#
# Every deployable declares its own `secretKeys`, and they differ on purpose —
# `indexer` gets no Stripe or Telnyx credential, `colyseus` gets three values,
# the web surfaces get one or two. Hard-coding those lists here would be a second
# statement of the same thing, and `helm-chart.test.ts` polices the chart's copy
# and not this one.
#
# ## Four PostgreSQL roles and four Cassandra roles, not one of each
#
# `values.yaml` derives `CASSANDRA_USERNAME` from each deployable's `role`, and
# PDD §5.1 wants the same separation in PostgreSQL: `jeiger_worker`,
# `jeiger_indexer` and `jeiger_game` are `.spec.managed.roles` with no DDL
# rights, "which is the point of having four of them". The `infra/local` compose
# stack creates all four (see `infra/local/.env`), so the rehearsal can honour it
# — and a rehearsal that gave every pod the owner's credentials would be quietly
# testing a permission model nobody runs.
#
# ## These are throwaway credentials on a throwaway cluster
#
# Every value below comes from `infra/local/.env`, which is the committed set of
# development passwords for a compose stack listening on loopback. Nothing here
# is a secret in the sense CLAUDE.md means, and nothing here is written to a
# file — `kubectl create secret --dry-run=client | kubectl apply -f -` keeps the
# values out of the shell history a `--from-literal` on the command line would
# leave behind.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../../.." && pwd)"
readonly SCRIPT_DIR REPO_ROOT
readonly NS="${JEIGER_NAMESPACE:-staging}"
readonly DATA_NS="${NS}-data"

DELETE=0
[[ ${1-} == '--delete' ]] && DELETE=1
readonly DELETE

cd "$REPO_ROOT"

# The compose stack's development passwords. Read from the file rather than
# repeated here, so a rotation there is not a silent mismatch.
#
# PARSED, not `source`d: Docker Compose's `.env` format is not shell. The file
# carries `OPENSEARCH_JAVA_OPTS=-Xms512m -Xmx512m`, and `source` on that runs
# `-Xmx512m` as a command — which is how the first attempt at this script failed,
# with an error naming a JVM flag.
while IFS= read -r line; do
  [[ $line =~ ^[[:space:]]*# ]] && continue
  [[ $line =~ ^([A-Za-z_][A-Za-z0-9_]*)=(.*)$ ]] || continue
  # The whole remainder is the value, quotes and spaces included, which is what
  # Compose does. No word splitting, no globbing, no command substitution.
  printf -v "${BASH_REMATCH[1]}" '%s' "${BASH_REMATCH[2]}"
done <infra/local/.env

# `role` → the PostgreSQL and Cassandra credential pair. The chart's own
# `$d.role` values: api, worker, indexer, game, none.
pg_password_for() {
  case "$1" in
    api) printf '%s' "$PG_API_PASSWORD" ;;
    worker) printf '%s' "$PG_WORKER_PASSWORD" ;;
    indexer) printf '%s' "$PG_INDEXER_PASSWORD" ;;
    game) printf '%s' "$PG_GAME_PASSWORD" ;;
    *) return 1 ;;
  esac
}

cassandra_password_for() {
  case "$1" in
    api) printf '%s' "$CASSANDRA_API_PASSWORD" ;;
    worker) printf '%s' "$CASSANDRA_WORKER_PASSWORD" ;;
    indexer) printf '%s' "$CASSANDRA_INDEXER_PASSWORD" ;;
    game) printf '%s' "$CASSANDRA_GAME_PASSWORD" ;;
    *) return 1 ;;
  esac
}

# One value per key the chart asks this deployable for.
#
# `uselibpqcompat=true&sslmode=require` on every DATABASE_URL, for the reason
# `values-local.yaml` gives: `pg` >= 8.16 treats a bare `sslmode=require` as
# `verify-full`, and the compose certificate carries `DNS:postgres` rather than
# a cluster service name. The connection is still TLS — the compose `pg_hba`
# rejects plaintext — it is the verification that is missing.
value_for() {
  local key="$1" role="$2"
  case "$key" in
    DATABASE_URL)
      printf 'postgresql://jeiger_%s:%s@postgres.%s.svc.cluster.local:5432/jeiger?uselibpqcompat=true&sslmode=require' \
        "$role" "$(pg_password_for "$role")" "$DATA_NS"
      ;;
    REDIS_URL) printf 'redis://:%s@redis.%s.svc.cluster.local:6379' "$REDIS_PASSWORD" "$DATA_NS" ;;
    CASSANDRA_PASSWORD) cassandra_password_for "$role" ;;
    OPENSEARCH_PASSWORD) printf '%s' "$OPENSEARCH_ADMIN_PASSWORD" ;;
    S3_ACCESS_KEY_ID) printf '%s' "$MINIO_ROOT_USER" ;;
    S3_SECRET_ACCESS_KEY) printf '%s' "$MINIO_ROOT_PASSWORD" ;;
    # Four values with no local equivalent. They are `secret()` in the schema
    # and OPTIONAL there, so a placeholder is what a deployment without the
    # vendor account has: `StripeClient` already logs "every charging route will
    # answer 503" rather than refusing to boot.
    CSRF_SECRET | NOTIFICATION_UNSUBSCRIBE_SECRET)
      # Deterministic per deployable rather than random, so a rerun does not
      # invalidate a session or an unsubscribe link somebody is holding.
      printf 'rehearsal-%s-%s' "$key" "$role" | sha256sum | cut -c1-48
      ;;
    # P75: api-core and colyseus must hold the SAME value (SECRETS.md) — the
    # room server's calls to /internal/game/* are refused otherwise — so it is
    # derived from nothing per-deployable. Added when v0.3.0, the first release
    # with the real game server, failed the gate on a colyseus crash loop.
    GAME_SERVICE_TOKEN) printf 'rehearsal-GAME_SERVICE_TOKEN' | sha256sum | cut -c1-64 ;;
    # P90b: api-worker signs the CMS revalidation push and web-consumer verifies
    # it, so both must hold the SAME value (SECRETS.md) — derived from nothing
    # per-deployable, like GAME_SERVICE_TOKEN. 64 hex characters: the schema
    # wants at least 32, because it is an HMAC key.
    CMS_REVALIDATE_SECRET) printf 'rehearsal-CMS_REVALIDATE_SECRET' | sha256sum | cut -c1-64 ;;
    STRIPE_SECRET_KEY) printf 'sk_test_rehearsal_not_a_real_key' ;;
    STRIPE_WEBHOOK_SECRET) printf 'whsec_rehearsal_not_a_real_key' ;;
    STRIPE_CONNECT_WEBHOOK_SECRET) printf 'whsec_rehearsal_connect_not_a_real_key' ;;
    STRIPE_CONNECT_CLIENT_ID) printf 'ca_rehearsal_not_a_real_id' ;;
    *)
      printf 'fleet-secrets.sh has no value for key %s\n' "$key" >&2
      return 1
      ;;
  esac
}

# `name<TAB>role<TAB>opensearchRole<TAB>secretName<TAB>key,key,…`, straight out
# of the chart. `opensearchRole` is its own field and not derivable from `role`:
# `api-worker` is `role: worker` and `opensearchRole: api`, because `AUTH-6`
# erasure has to delete a subject's documents and OpenSearch has two roles where
# PostgreSQL has four. Guessing it from `role` is how the first version of this
# left `api-worker` authenticating as a user that does not exist.
mapfile -t DEPLOYABLES < <(node -e '
  const { readFileSync } = require("node:fs");
  const text = readFileSync("infra/helm/jeiger/values.yaml", "utf8");
  let name = null, role = null, osRole = null, secretName = null, keys = [], inKeys = false;
  const flush = () => {
    if (name && secretName && keys.length) console.log([name, role ?? "none", osRole ?? "none", secretName, keys.join(",")].join("\t"));
    role = null; osRole = null; secretName = null; keys = []; inKeys = false;
  };
  for (const line of text.split("\n")) {
    const m = /^  ([a-z][a-z0-9-]*):$/.exec(line);
    if (m) { flush(); name = m[1]; continue; }
    const r = /^    role: (\S+)$/.exec(line);
    if (r) role = r[1];
    const o = /^    opensearchRole: (\S+)$/.exec(line);
    if (o) osRole = o[1];
    const s = /^    secretName: (\S+)$/.exec(line);
    if (s) secretName = s[1];
    if (/^    secretKeys:$/.test(line)) { inKeys = true; continue; }
    if (inKeys) {
      // A comment inside the list is not its end (P75: P58 put one before
      // GAME_SERVICE_TOKEN, and every key after it silently fell out).
      if (/^\s*#/.test(line)) continue;
      const k = /^      - (\S+)$/.exec(line);
      if (k) keys.push(k[1]); else inKeys = false;
    }
  }
  flush();
')

((${#DEPLOYABLES[@]})) || {
  printf 'no deployables with secretKeys found in the chart\n' >&2
  exit 1
}

for entry in "${DEPLOYABLES[@]}"; do
  IFS=$'\t' read -r name role osRole secretName keys <<<"$entry"

  if ((DELETE)); then
    kubectl delete secret "$secretName" -n "$NS" --ignore-not-found
    continue
  fi

  args=()
  IFS=',' read -ra keyList <<<"$keys"
  for key in "${keyList[@]}"; do
    # TASK-112: the SES relay has no local equivalent and no placeholder —
    # any URL would be dialled. Absent, `SmtpEmailAdapter.isConfigured()` is
    # false and email reports unavailable, which is the rehearsal's state.
    [[ $key == SMTP_URL ]] && continue
    # TASK-111: every TELNYX_* is optional (ADR-175). Absent, SMS, the voice
    # OTP, inbound texts and the receptionist report unavailable — the
    # rehearsal's state, and nothing could ever text or call anybody.
    [[ $key == TELNYX_* ]] && continue
    args+=(--from-literal="${key}=$(value_for "$key" "$role")")
  done

  # DEVIATION — one OpenSearch user, not two.
  #
  # `jeiger.envSources` puts `OPENSEARCH_USERNAME` in the ConfigMap, derived from
  # the deployable's `opensearchRole`, because `infra/k8s/data` defines
  # `jeiger_api` and `jeiger_indexer` in `internal_users.yml`. The compose
  # OpenSearch has neither: it ships a single `admin`. A Secret key wins over a
  # ConfigMap key of the same name (`jeiger.envFrom` orders them that way on
  # purpose), so overriding it here is the one-line fix — and it is a fix, not a
  # preference: without it `db:migrate:search` fails the pre-upgrade hook with
  # `Response Error`, which is what OpenSearch says for a 401 and which names
  # nothing. That is exactly how this was found.
  if [[ $osRole != 'none' ]]; then
    args+=(--from-literal="OPENSEARCH_USERNAME=admin")
  fi

  kubectl create secret generic "$secretName" -n "$NS" "${args[@]}" \
    --dry-run=client -o yaml | kubectl apply -f - >/dev/null

  printf '  %-22s %-26s %d key(s), role=%s\n' "$name" "$secretName" "${#keyList[@]}" "$role"
done

if ((DELETE)); then
  printf '\nremoved the per-deployable Secrets from %s\n' "$NS"
else
  printf '\n%d Secret(s) applied in %s. These are the compose stack development\n' \
    "${#DEPLOYABLES[@]}" "$NS"
  printf 'credentials; a real cluster uses the SealedSecrets in docs/SECRETS.md.\n'
fi
