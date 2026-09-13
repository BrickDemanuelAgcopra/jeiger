#!/usr/bin/env bash
# Dashboards as code: `dashboards/*.json` -> ConfigMaps the Grafana sidecar loads.
#
#   ./03-dashboards.sh            # sync every dashboard
#   ./03-dashboards.sh --prune    # …and delete ConfigMaps for files that are gone
#   ./03-dashboards.sh --check    # validate the JSON and print what would change
#
# Called by `01-install.sh`, and on its own whenever a dashboard file changes —
# which is the point of this being a separate script: editing a panel should not
# mean a `helm upgrade` of Prometheus.
#
# ## How the loading works, and what makes it code rather than clicking
#
# kube-prometheus-stack runs a sidecar next to Grafana that watches for ConfigMaps
# labelled `grafana_dashboard: "1"` in any namespace and writes their contents into
# Grafana's provisioning directory. So a ConfigMap per file is the whole mechanism —
# no API calls, no credentials, no ordering.
#
# `allowUiUpdates: false` in the values is the other half. A change made in the
# browser is overwritten on the next sync, so the files in `dashboards/` cannot
# drift into being a stale copy of the real definition. Someone who wants to keep a
# change made in the UI exports the JSON and commits it, which is the right
# workflow and the one `docs/OBSERVABILITY.md` describes.
#
# ## The folder annotation
#
# `grafana_folder` puts JEIGER's dashboards in their own folder rather than in a
# flat list beside the thirty the chart ships. It works because the values set
# `sidecar.dashboards.folderAnnotation` and `provider.foldersFromFilesStructure`;
# one without the other silently does nothing.

source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

require_cmd kubectl
require_reachable_cluster

PRUNE=0
CHECK_ONLY=0
for arg in "$@"; do
  case "$arg" in
    --prune) PRUNE=1 ;;
    --check) CHECK_ONLY=1 ;;
    *) die "unknown argument: ${arg}" ;;
  esac
done

readonly DASHBOARD_DIR="${OBS_DIR}/dashboards"
readonly FOLDER='JEIGER'
# The ConfigMap name is derived from the filename, so `jeiger-api.json` becomes
# `grafana-dashboard-jeiger-api`. Derived rather than listed: a dashboard added to
# the directory is picked up with no edit here, which is what "as code" has to mean
# for anybody to keep doing it.
readonly CM_PREFIX='grafana-dashboard-'

# ---------------------------------------------------------------------------
# Validate before applying
# ---------------------------------------------------------------------------
# A malformed dashboard is accepted by Kubernetes, written by the sidecar and
# rejected by Grafana — which logs it and carries on serving a gallery with one
# dashboard missing. Nothing fails, so nobody notices. `jq` here is a cheap gate
# against the commonest cause, and `test/infra/observability.test.ts` is the real
# one: it parses every file, checks every panel has a title and a resolvable
# datasource, and asserts that every `jeiger_*` metric a panel names is one the
# application actually emits.
validate() {
  local file="$1" host name uid
  command -v jq >/dev/null 2>&1 || {
    warn "jq is not installed; skipping JSON validation of $(basename "$file")"
    return 0
  }

  # EVERY `jq` CALL TAKES THE HOST PATH. On Windows jq is a native binary and
  # `$OBS_DIR` is an absolute Unix path, so `jq empty /c/dev/...` fails with
  # "Could not open file: No such file or directory" — and the first version of
  # this function reported that as `jeiger-api.json is not valid JSON`, which sent
  # its author to inspect a file that was perfectly fine. Two mistakes in one
  # line: the missing conversion, and an error message that assumed WHY jq failed.
  host="$(hostpath "$file")"

  jq empty "$host" 2>/dev/null || die "jq could not read $(basename "$file") as JSON.
Either the file is malformed or jq could not open it at all — its own words:

  $(jq empty "$host" 2>&1 | head -2)"

  uid="$(jq -r '.uid // empty' "$host")"
  [[ -n $uid ]] || die "$(basename "$file") has no .uid. Grafana needs a stable uid,
or every sync creates a duplicate dashboard instead of updating the existing one."

  name="$(jq -r '.title // empty' "$host")"
  [[ -n $name ]] || die "$(basename "$file") has no .title"

  # A dashboard carrying an `id` from the Grafana instance it was exported from is
  # the classic export mistake: the sidecar writes it, Grafana tries to match the
  # id, and on a different instance that id belongs to something else.
  [[ "$(jq -r '.id' "$host")" == 'null' ]] ||
    die "$(basename "$file") has a non-null .id — strip it. An exported dashboard
carries the id of the instance it came from, which means something different here."
}

# ---------------------------------------------------------------------------

((CHECK_ONLY)) || log "syncing dashboards into ${OBS_NAMESPACE}"

declare -a expected=()
shopt -s nullglob
for file in "${DASHBOARD_DIR}"/*.json; do
  base="$(basename "$file" .json)"
  cm="${CM_PREFIX}${base}"
  expected+=("$cm")

  validate "$file"

  if ((CHECK_ONLY)); then
    printf '  %-44s %s\n' "$(basename "$file")" \
      "$(command -v jq >/dev/null 2>&1 && jq -r '"uid=" + .uid + "  panels=" + (([.panels[]? , (.rows[]?.panels[]? // empty)] | length) | tostring)' "$(hostpath "$file")" || echo 'jq missing')"
    continue
  fi

  # `create --dry-run=client | apply` rather than `create`: idempotent, and it is
  # the only form that UPDATES an existing ConfigMap's data. `kubectl create` on an
  # existing name fails, and `kubectl replace` deletes and recreates — which the
  # sidecar sees as a removal followed by an addition and briefly serves a Grafana
  # with the dashboard missing.
  kube -n "$OBS_NAMESPACE" create configmap "$cm" \
    --from-file="${base}.json=$(hostpath "$file")" \
    --dry-run=client -o yaml |
    kube label --local -f - --dry-run=client -o yaml \
      "${DASHBOARD_LABEL}=${DASHBOARD_LABEL_VALUE}" |
    kube annotate --local -f - --dry-run=client -o yaml \
      "grafana_folder=${FOLDER}" |
    kube apply -f -
done
shopt -u nullglob

if ((CHECK_ONLY)); then
  log "${#expected[@]} dashboard file(s) validated"
  exit 0
fi

# ---------------------------------------------------------------------------
# --prune
# ---------------------------------------------------------------------------
# Deliberately opt-in. A dashboard file renamed in a commit would otherwise leave
# the old ConfigMap behind and Grafana would show both — but a sync run from a
# partial checkout with `--prune` on by default would delete every dashboard it
# could not see. Destructive behaviour asks.
if ((PRUNE)); then
  log 'pruning dashboards with no file'
  mapfile -t present < <(kube -n "$OBS_NAMESPACE" get configmap \
    -l "${DASHBOARD_LABEL}=${DASHBOARD_LABEL_VALUE}" \
    -o jsonpath='{range .items[*]}{.metadata.name}{"\n"}{end}' 2>/dev/null || true)

  for cm in "${present[@]}"; do
    # Only ours. The chart's own dashboards carry the same label and deleting them
    # would strip the Kubernetes gallery on every sync.
    [[ $cm == "${CM_PREFIX}"* ]] || continue
    found=0
    for want in "${expected[@]}"; do
      [[ $cm == "$want" ]] && found=1 && break
    done
    ((found)) || {
      log "deleting ${cm} (no matching file)"
      kube -n "$OBS_NAMESPACE" delete configmap "$cm"
    }
  done
fi

log "${#expected[@]} dashboard(s) synced. The sidecar picks them up within a minute."
