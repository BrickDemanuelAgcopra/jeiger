#!/usr/bin/env bash
# Does the observability stack actually work? (P40 · TASK-040 acceptance.)
#
#   ./02-verify.sh staging                 # the whole suite, minus the slow parts
#   ./02-verify.sh staging --burst         # …plus a synthetic 5xx burst, and wait
#                                          # for the burn-rate alert to fire
#   ./02-verify.sh staging --trace         # …plus a span with jeiger.event_id,
#                                          # searched back out of Tempo by TraceQL
#   ./02-verify.sh staging --redaction     # …plus: a known secret through the API,
#                                          # then searched for in Loki (must be absent)
#   ./02-verify.sh staging --pins          # the two versions.env files agree
#   ./02-verify.sh staging --disk          # the metric PDD 17's disk alert rests on,
#                                          # and that it is the right filesystem
#   ./02-verify.sh staging --all           # everything
#
# ## What this is for
#
# `apps/api/test/infra/observability.test.ts` already proves that every metric a
# dashboard names is one the code emits. That is a unit test and it runs offline.
# What it CANNOT prove is that the metric arrives — that the collector is reachable,
# that the ServiceMonitor matched, that the label the panel groups by exists on the
# real series. Every one of those failures produces an empty graph and no error
# anywhere, which during an incident reads as "the system is quiet".
#
# So this asks the cluster. Same `pass`/`fail` counting as
# `infra/k8s/bootstrap/06-verify.sh`, and the same contract: it changes nothing
# except during `--burst` and `--trace`, which say what they are doing.

source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

require_cmd kubectl
require_reachable_cluster

BURST=0
TRACE=0
REDACTION=0
PINS=0
DISK=0
ARGS=()
for arg in "$@"; do
  case "$arg" in
    --burst) BURST=1 ;;
    --trace) TRACE=1 ;;
    --redaction) REDACTION=1 ;;
    --pins) PINS=1 ;;
    --disk) DISK=1 ;;
    --all) BURST=1 TRACE=1 REDACTION=1 PINS=1 DISK=1 ;;
    -*) die "unknown flag: ${arg}" ;;
    *) ARGS+=("$arg") ;;
  esac
done
require_env_arg "${ARGS[0]-}"

PASS=0
FAIL=0
pass() {
  printf '%s  PASS%s  %s\n' "$C_GREEN" "$C_OFF" "$*"
  PASS=$((PASS + 1))
}
fail() {
  printf '%s  FAIL%s  %s\n' "$C_RED" "$C_OFF" "$*"
  FAIL=$((FAIL + 1))
}
note() { printf '%s        %s%s\n' "$C_DIM" "$*" "$C_OFF"; }

# ---------------------------------------------------------------------------
# The probe pod
# ---------------------------------------------------------------------------
# One pod, exec'd into for every HTTP check. `manifests/90-verify-probe.yaml.tmpl`
# explains why it is a pod rather than a port-forward and why it is long-lived
# rather than one per call.
readonly PROBE='obs-verify-probe'
# The SECOND copy, in the app namespace, for the two checks that drive real traffic
# at api-core. See the template's header: `observability` has no egress to an app
# namespace and should not gain one so that a script can run.
readonly APP_PROBE='obs-verify-driver'

cleanup_probe() {
  kube -n "$OBS_NAMESPACE" delete pod "$PROBE" --ignore-not-found --now >/dev/null 2>&1 || true
  kube -n "$APP_NS" delete pod "$APP_PROBE" --ignore-not-found --now >/dev/null 2>&1 || true
}

# render_probe <namespace> <name>
render_probe() {
  local rendered
  rendered="$(mktemp)"
  PROBE_NAMESPACE="$1" PROBE_NAME="$2"     render "${OBS_DIR}/manifests/90-verify-probe.yaml.tmpl" PROBE_NAMESPACE PROBE_NAME     >"$rendered"
  kube apply -f "$(hostpath "$rendered")" >/dev/null
  rm -f "$rendered"
}

start_probe() {
  cleanup_probe
  render_probe "$OBS_NAMESPACE" "$PROBE"
  kube -n "$OBS_NAMESPACE" wait --for=condition=Ready "pod/${PROBE}" --timeout=120s >/dev/null ||
    die "the verification probe pod never became Ready.
That is itself a finding: it is an ordinary \`restricted\` pod, so if it cannot
start, neither can anything else in this namespace. Check
  kubectl -n ${OBS_NAMESPACE} describe pod ${PROBE}"
}

# Started only by --redaction and --burst, because most runs need no app namespace
# at all and a cluster with no api-core should not be made to wait for a pod.
APP_PROBE_READY=0
start_app_probe() {
  ((APP_PROBE_READY)) && return 0
  kube get namespace "$APP_NS" >/dev/null 2>&1 || return 1
  render_probe "$APP_NS" "$APP_PROBE" || return 1
  kube -n "$APP_NS" wait --for=condition=Ready "pod/${APP_PROBE}" --timeout=120s >/dev/null ||
    return 1
  APP_PROBE_READY=1
}

# Even on a die() or a Ctrl-C — an abandoned probe pod makes the next run's
# `kubectl apply` fight with a pod in Terminating.
trap cleanup_probe EXIT

# probe <curl args...> — from `observability`.
probe() {
  kube -n "$OBS_NAMESPACE" exec "$PROBE" --     curl --silent --show-error --max-time 25 "$@" 2>/dev/null
}

# app_probe <curl args...> — from the app namespace, for calls to api-core.
app_probe() {
  kube -n "$APP_NS" exec "$APP_PROBE" --     curl --silent --show-error --max-time 25 "$@" 2>/dev/null
}

# ---------------------------------------------------------------------------
# Tiny JSON helpers
# ---------------------------------------------------------------------------
# `jq` is not assumed: `03-dashboards.sh` already treats it as optional, and a
# verification script that silently skips half its checks on a machine without it
# is worse than one that does its own crude extraction. These are deliberately
# simple — they count occurrences and pull one scalar — which is all that is
# needed and is why no parser is required.

# json_count <needle> — how many times a literal appears in stdin.
json_count() { grep -o "$1" | grep -c '' || true; }

# The Prometheus, Grafana, Alertmanager, Tempo and Loki addresses. Derived from the
# release name rather than hard-coded, so a renamed release is one edit in
# versions.env.
readonly PROM="http://${KPS_RELEASE}-prometheus.${OBS_NAMESPACE}.svc:9090"
readonly ALERTMANAGER="http://${KPS_RELEASE}-alertmanager.${OBS_NAMESPACE}.svc:9093"
readonly GRAFANA="http://${KPS_RELEASE}-grafana.${OBS_NAMESPACE}.svc:80"
readonly TEMPO="http://${TEMPO_RELEASE}.${OBS_NAMESPACE}.svc:3200"
readonly LOKI="http://${LOKI_RELEASE}.${OBS_NAMESPACE}.svc:3100"
readonly COLLECTOR="http://${OTELCOL_RELEASE}.${OBS_NAMESPACE}.svc"

# api-core's address, DISCOVERED rather than assumed. `--redaction` and `--burst`
# both talk to the running API, and both first had `:3000` written into them from
# memory while `infra/helm/jeiger/values.yaml` has said `3001` since P38. The
# redaction check reported "the API did not answer" and then PASSED anyway — an
# absent secret and an unreachable API look identical to it — so a wrong port here
# is a check that silently proves nothing. Reading the Service is one call and
# cannot drift from the chart.
api_core_base() {
  local port
  port="$(kube -n "$APP_NS" get svc api-core \
    -o jsonpath='{.spec.ports[0].port}' 2>/dev/null || true)"
  [[ -n $port ]] || return 1
  printf 'http://api-core.%s.svc:%s' "$APP_NS" "$port"
}

printf '\n'
log "verifying the observability stack (${JEIGER_ENV})"
printf '\n'

# ===========================================================================
log '1. the namespace, and the one Pod Security decision that shapes it'
# ===========================================================================
level="$(kube get namespace "$OBS_NAMESPACE" \
  -o jsonpath='{.metadata.labels.pod-security\.kubernetes\.io/enforce}' 2>/dev/null || true)"
if [[ $level == 'restricted' ]]; then
  pass "${OBS_NAMESPACE} enforces restricted"
else
  fail "${OBS_NAMESPACE} enforces '${level:-nothing}', expected restricted"
fi

# node-exporter lives in `observability-node` AND NOWHERE ELSE (ADR-047 section 4).
# Both halves are asserted, because both would be silent failures:
#
#   · absent entirely -> PDD 17's disk alert has no metric and can never fire;
#   · running in `observability` -> that namespace is no longer `restricted` in
#     practice whatever its label says, and the point of the split is gone.
node_exporter_ns="$(kube get pods --all-namespaces \
  -l app.kubernetes.io/name=prometheus-node-exporter \
  -o jsonpath='{range .items[*]}{.metadata.namespace}{"\n"}{end}' 2>/dev/null | sort -u || true)"
if [[ -z $node_exporter_ns ]]; then
  fail 'node-exporter is NOT running. PDD 17s disk alert is built on
        node_filesystem_avail_bytes, which nothing else publishes — so
        JeigerVolumeAlmostFull and JeigerVolumeFillingUp cannot fire. ADR-047
        section 4 has the history: the first design used kubelet_volume_stats_*,
        which does not exist on local-path storage.'
elif [[ $node_exporter_ns == 'observability-node' ]]; then
  pass 'node-exporter runs in observability-node, and only there (ADR-047 §4)'
  ne_level="$(kube get namespace observability-node \
    -o jsonpath='{.metadata.labels.pod-security\.kubernetes\.io/enforce}' 2>/dev/null || true)"
  if [[ $ne_level == 'privileged' ]]; then
    pass 'observability-node enforces privileged — the one namespace that has to'
  else
    fail "observability-node enforces '${ne_level:-nothing}'. node-exporter needs
        hostPID, hostNetwork and a hostPath mount of /, so it cannot start."
  fi
  # And nothing ELSE is in there. The exemption is worth one DaemonSet; a second
  # workload in a privileged namespace is how an exemption becomes a habit.
  ne_others="$(kube -n observability-node get pods \
    -o jsonpath='{range .items[*]}{.metadata.labels.app\.kubernetes\.io/name}{"\n"}{end}' 2>/dev/null |
    sort -u | grep -v '^prometheus-node-exporter$' | grep -v '^$' || true)"
  if [[ -z $ne_others ]]; then
    pass 'nothing else is scheduled in observability-node'
  else
    fail "observability-node holds more than node-exporter: ${ne_others}
        It is a privileged namespace; one DaemonSet is what the exemption bought."
  fi
else
  fail "node-exporter is running in '${node_exporter_ns}' rather than
        observability-node. If that is 'observability', then that namespace is no
        longer restricted in practice whatever its label says — and the point of
        splitting them (ADR-047 section 4) is gone."
fi

# A LoadBalancer next to an unauthenticated Prometheus is the one internet exposure
# no NetworkPolicy would catch, so the quota that forbids it is asserted directly —
# the same check 06-verify.sh makes on prod-data.
if kube -n "$OBS_NAMESPACE" create service loadbalancer should-not-exist --tcp=9090:9090 \
  --dry-run=server >/dev/null 2>&1; then
  fail "${OBS_NAMESPACE} accepted a LoadBalancer Service — the quota is not in force"
  kube -n "$OBS_NAMESPACE" delete service should-not-exist --ignore-not-found >/dev/null 2>&1 || true
else
  pass "${OBS_NAMESPACE} refuses a LoadBalancer Service (quota services.loadbalancers=0)"
fi
printf '\n'

# ===========================================================================
log '2. the workloads'
# ===========================================================================
kube -n "$OBS_NAMESPACE" get pods -o wide --no-headers 2>/dev/null | sed 's/^/        /' || true
printf '\n'
for target in \
  "statefulset/prometheus-${KPS_RELEASE}-prometheus" \
  "statefulset/alertmanager-${KPS_RELEASE}-alertmanager" \
  "deployment/${KPS_RELEASE}-grafana" \
  "deployment/${KPS_RELEASE}-operator" \
  "deployment/${KPS_RELEASE}-kube-state-metrics" \
  "statefulset/${TEMPO_RELEASE}" \
  "statefulset/${LOKI_RELEASE}" \
  "deployment/${ALLOY_RELEASE}" \
  "deployment/${OTELCOL_RELEASE}"; do
  if kube -n "$OBS_NAMESPACE" rollout status "$target" --timeout=180s >/dev/null 2>&1; then
    pass "${target} rolled out"
  else
    fail "${target} is not ready"
    kube -n "$OBS_NAMESPACE" get "$target" -o wide 2>&1 | sed 's/^/          /' >&2 || true
  fi
done
printf '\n'

start_probe

# ===========================================================================
log '3. Prometheus: is anything scraping?'
# ===========================================================================
targets="$(probe "${PROM}/api/v1/targets?state=active" || true)"
if [[ -z $targets ]]; then
  fail 'Prometheus did not answer /api/v1/targets'
else
  up="$(json_count '"health":"up"' <<<"$targets")"
  down="$(json_count '"health":"down"' <<<"$targets")"
  # A floor as well as "none down". Fourteen is what a correct install produces on
  # this chart; ten leaves room for a component switched off in a sizing file
  # without leaving room for the missing-label bug the named checks below catch.
  if ((down == 0 && up >= 10)); then
    pass "${up} scrape target(s) up, none down"
  elif ((down == 0)); then
    fail "only ${up} scrape target(s) up and none down — too few. A correct install
        has around fourteen. The named checks below say which is missing."
  else
    fail "${up} target(s) up and ${down} DOWN"
    # Which ones, and why. A permanently-down target is how "are all targets up?"
    # stops being a question with a useful answer, which is why
    # values/kube-prometheus-stack.values.yaml disables the four k3s does not
    # expose. `down_targets` (lib.sh) names each one with its scrape error.
    down_targets <<<"$targets" | head -10 | sed 's/^/          /' >&2 || true
  fi
fi

# WHICH targets, not how many. "None down" is a check that passes on a Prometheus
# scraping almost nothing, and it did: the first install here reported
# "5 scrape target(s) up, none down" with no kubelet, no API server and no
# kube-state-metrics, because the chart's own ServiceMonitors did not carry the
# selector label. Nothing was down — the targets did not exist.
#
# So each target something depends on is named. `grep` over the JSON rather than
# `jq`, for the reason the header gives.
check_target() {
  local needle="$1" what="$2"
  if grep -q "$needle" <<<"$targets"; then
    pass "scrape target present: ${what}"
  else
    fail "NO scrape target for ${what} (searched for '${needle}').
        A missing target is silent: Prometheus reports nothing down because there is
        nothing to be down. Check that the object carries the label
        jeiger.com/observability=true — for the chart's own monitors that is
        commonLabels in values/kube-prometheus-stack.values.yaml."
  fi
}

# THE BRIDGE first. Everything apps/api records arrives through this one scrape, so
# its absence is the difference between a fully instrumented application and a
# completely invisible one.
check_target 'otel-collector-bridge' 'the otel-collector metrics bridge (every jeiger_* metric)'
# The kubelet, which carries cAdvisor's per-container CPU and memory — half of
# every "is this pod being throttled" question, and the only per-container numbers
# the cluster produces.
check_target 'kubelet' 'the kubelet (cAdvisor and per-container resources)'
check_target 'kube-state-metrics' 'kube-state-metrics (pod restarts, rollouts)'
check_target 'apiserver' 'the Kubernetes API server'
# node-exporter, which is the ONLY source of the filesystem metric PDD 17's disk
# alert rests on (ADR-047 section 4). Section 10 checks the series; this checks
# that Prometheus can actually reach the exporter across the namespace boundary,
# which is a different failure with a different fix.
check_target 'prometheus-node-exporter' 'node-exporter (the disk alert s only source)'

# etcd (TASK-108z), prod sizing only: the kubeEtcd scrape names the three server
# addresses, so ALL THREE must be up — two of three is a node whose k3s never got
# `etcd-expose-metrics` (infra/k8s/bootstrap/08-etcd-metrics.sh), and its etcd
# alerts would be silent for exactly the node that needs them.
#
# How many is "all" is counted from the nodes carrying the etcd role: three on the
# Contabo fleet, ONE on the EC2 host (ADR-178), where a fixed 3 failed a healthy
# install (TASK-235, 2026-11-12).
if [[ $JEIGER_ENV == prod ]]; then
  etcd_want="$(kube get nodes -l node-role.kubernetes.io/etcd=true --no-headers 2>/dev/null | grep -c . || true)"
  etcd_up="$(probe --get --data-urlencode 'query=sum(up{job="kube-etcd"})' \
    "${PROM}/api/v1/query" || true)"
  if [[ $etcd_want -gt 0 ]] && grep -q "\"value\":\\[[0-9.]*,\"${etcd_want}\"\\]" <<<"$etcd_up"; then
    pass "etcd: ${etcd_want}/${etcd_want} members scraped (kube-etcd)"
  else
    fail "etcd: not ${etcd_want}/${etcd_want} members scraped (kube-etcd). Run
        sudo infra/k8s/bootstrap/08-etcd-metrics.sh --verify on each server; a member
        missing here has no etcd alerting. Prometheus answered:
        $(head -c 300 <<<"$etcd_up")"
  fi
fi
printf '\n'

# ===========================================================================
log '4. the alert rules'
# ===========================================================================
rules="$(probe "${PROM}/api/v1/rules" || true)"
# The nine PDD §17 and P40-prompt alerts. Named individually rather than counted:
# a refactor that drops one is a capability lost silently, and a count would not
# notice a rename. The same list `test/infra/observability.test.ts` asserts offline.
for alert in \
  JeigerApiErrorBudgetBurnFast JeigerApiErrorBudgetBurnMedium \
  JeigerApiErrorBudgetBurnSlow JeigerApiErrorBudgetBurnVerySlow \
  JeigerQueueBacklogAge JeigerGameTimerJobsFailing \
  JeigerWebhookHandlerFailing JeigerPostgresReplicationLag JeigerVolumeAlmostFull \
  JeigerEtcdSlowApplies JeigerEtcdLeaderChanges JeigerEtcdNoLeader \
  JeigerNodeCpuSteal JeigerNodeIowait JeigerNodeIoPressure JeigerNodeCpuPressure; do
  if grep -q "\"name\":\"${alert}\"" <<<"$rules"; then
    pass "rule loaded: ${alert}"
  else
    fail "rule NOT loaded: ${alert}"
  fi
done

# A rule group Prometheus accepted and cannot evaluate is the quiet failure: it
# appears in /api/v1/rules with an error and never fires.
# It matters WHOSE rule it is, and the first version of this check did not say. A
# broken rule is a broken rule either way, but "JeigerApiErrorBudgetBurnFast cannot
# evaluate" and "the chart's kube-apiserver-availability rules cannot evaluate" lead
# to completely different places at 3am, and the difference is one grep.
#
# The failing rule's own name is between the previous `"name":` and the error, so it
# is pulled out rather than printing the whole object.
broken="$(tr '}' '\n' <<<"$rules" | grep -B4 '"health":"err"' |
  grep -oE '"name":"[^"]*"' | sed 's/"name":"//;s/"//' | sort -u || true)"
if [[ -n $broken ]]; then
  fail 'at least one rule cannot be evaluated:'
  while IFS= read -r name; do
    [[ -n $name ]] || continue
    if [[ $name == jeiger* || $name == Jeiger* ]]; then
      printf '          %s   <- JEIGER'"'"'s own (alerts/ or the SLI)\n' "$name" >&2
    else
      printf '          %s   (kube-prometheus-stack)\n' "$name" >&2
    fi
  done <<<"$broken"
  grep -oE '"lastError":"[^"]+"' <<<"$rules" | sort -u | head -3 |
    sed 's/^/          /' >&2 || true
  note 'A "duplicate sample for timestamp" on a chart rule after the host clock'
  note 'jumped (a VM suspend, a laptop sleep) clears itself once the window moves.'
else
  pass 'every rule evaluates without error'
fi

# The recording rules the burn-rate alerts are built on. If these are absent the
# alerts are syntactically fine and can never fire — the single most dangerous
# state this directory can be in, because nothing else would report it.
sli="$(probe "${PROM}/api/v1/query?query=jeiger:api_error_ratio:rate1h" || true)"
if grep -q '"status":"success"' <<<"$sli"; then
  if grep -q '"result":\[\]' <<<"$sli"; then
    note 'jeiger:api_error_ratio:rate1h has no samples yet — api-core has served no'
    note 'requests in the last hour. The rule is loaded; JeigerApiNoTelemetry is the'
    note 'alert that fires if that stays true.'
    pass 'the SLI recording rule is loaded (no samples yet)'
  else
    pass 'the SLI recording rule is producing samples'
  fi
else
  fail 'Prometheus could not evaluate jeiger:api_error_ratio:rate1h'
fi
printf '\n'

# ===========================================================================
log '5. Alertmanager: is an alert able to reach a human?'
# ===========================================================================
# `Watchdog` is kube-prometheus-stack's always-firing dead-man's switch. Its
# presence is the cheapest possible proof that the whole path — rule evaluation,
# Alertmanager discovery, routing — is alive.
am_alerts="$(probe "${ALERTMANAGER}/api/v2/alerts" || true)"
if grep -q '"alertname":"Watchdog"' <<<"$am_alerts"; then
  pass 'Watchdog has reached Alertmanager (the rule path works end to end)'
else
  fail 'Watchdog is not in Alertmanager. Either Prometheus is not sending alerts
        there, or the chart default rule was disabled — and with it the only
        signal that would tell you monitoring had stopped.'
fi

am_status="$(probe "${ALERTMANAGER}/api/v2/status" || true)"
if grep -q 'jeiger-page' <<<"$am_status"; then
  pass 'the JEIGER routing is loaded (receiver jeiger-page present)'
  if grep -q 'email_configs' <<<"$am_status" && grep -q 'telegram_configs' <<<"$am_status"; then
    pass 'page alerts route to BOTH email and Telegram (PDD §17)'
  else
    fail 'the JEIGER routing is loaded but has no email and/or Telegram receiver.
        01-install.sh installs a DEGRADED config when the ALERT_* variables are
        unset — see docs/ALERTS.md. Alerts fire and notify nobody.'
  fi
else
  fail 'Alertmanager is running the DEGRADED routing: every route goes nowhere.
        Set ALERT_EMAIL_TO, ALERT_EMAIL_FROM, ALERT_SMTP_SMARTHOST,
        ALERT_SMTP_USERNAME, ALERT_SMTP_PASSWORD, ALERT_TELEGRAM_CHAT_ID and
        ALERT_TELEGRAM_BOT_TOKEN and re-run 01-install.sh. docs/ALERTS.md.'
fi
printf '\n'

# ===========================================================================
log '6. Grafana: datasources and dashboards'
# ===========================================================================
grafana_password="$(kube -n "$OBS_NAMESPACE" get secret grafana-admin \
  -o jsonpath='{.data.admin-password}' 2>/dev/null | base64 -d 2>/dev/null || true)"
if [[ -z $grafana_password ]]; then
  fail 'cannot read the grafana-admin secret; skipping the Grafana checks'
else
  # `-u` on the exec'd curl. The password is an argument to a process inside a pod
  # this script owns and deletes — not written to a file, not in the pod spec.
  auth=(-u "admin:${grafana_password}")

  # A datasource Grafana has provisioned but cannot reach is the most common way
  # for a correct dashboard to draw nothing, so each is health-checked rather than
  # merely listed.
  for uid in "$DS_PROMETHEUS" "$DS_TEMPO" "$DS_LOKI"; do
    health="$(probe "${auth[@]}" "${GRAFANA}/api/datasources/uid/${uid}/health" || true)"
    if grep -q '"status":"OK"' <<<"$health"; then
      pass "datasource ${uid} is healthy"
    else
      fail "datasource ${uid} is NOT healthy: ${health:-no response}"
    fi
  done

  # Every dashboard file, by uid. `03-dashboards.sh` syncs ConfigMaps and the
  # sidecar loads them, so a file that is present and a dashboard that is loaded
  # are different facts — the gap is a malformed JSON that Grafana logged and
  # skipped.
  loaded="$(probe "${auth[@]}" "${GRAFANA}/api/search?type=dash-db&limit=200" || true)"
  shopt -s nullglob
  for file in "${OBS_DIR}"/dashboards/*.json; do
    uid="$(sed -n 's/^[[:space:]]*"uid":[[:space:]]*"\([^"]*\)".*/\1/p' "$file" | head -1)"
    if grep -q "\"uid\":\"${uid}\"" <<<"$loaded"; then
      pass "dashboard loaded: ${uid}"
    else
      fail "dashboard NOT loaded: ${uid} ($(basename "$file")).
        The ConfigMap may be present and the JSON rejected — check the
        grafana-sc-dashboard sidecar's logs."
    fi
  done
  shopt -u nullglob
fi
printf '\n'

# ===========================================================================
log '7. do the panels return data? (PDD §17, "dashboards render with live data")'
# ===========================================================================
# THE PANELS' OWN QUERIES, pulled out of the committed JSON — not queries written
# here. A check that invented its own PromQL would prove Prometheus works and
# nothing about whether the dashboards do, which is the whole question.
#
# A panel with no series is NOT a failure on its own: half of them are supposed to
# be empty on a cluster with no traffic (`game` until a match is played, and `event-funnel` until an event is sent), and the placeholder
# rows say so. What is reported is the count, so a human reading this output can see
# which parts of PDD §17's table are live — and `--burst` below makes the API ones
# non-empty on purpose.
readonly PANEL_PROBES=(
  'jeiger_http_server_requests_total|API: requests per module'
  'jeiger_entitlement_decisions_total|API: entitlement deny reasons'
  'http_server_request_duration_seconds_count|API: the SLO denominator'
  'jeiger_queue_waiting|Queues: depth'
  'jeiger_queue_oldest_waiting_age_seconds|Queues: age'
  'jeiger_notification_deliveries_total|Notifications: delivery by provider'
  'jeiger_commerce_webhooks_total|Commerce: webhook outcomes'
  'jeiger_event_funnel_total|Event funnel: steps (P47)'
  'jeiger_game_reminders_total|Game: countdown reminders (P60, apps/api)'
  'jeiger_game_rooms_active|Game: active rooms (P59, apps/game)'
  'node_filesystem_avail_bytes|Data stores: free space per filesystem'
  'kube_pod_container_status_restarts_total|Cluster: kube-state-metrics'
)
for entry in "${PANEL_PROBES[@]}"; do
  metric="${entry%%|*}"
  label="${entry#*|}"
  result="$(probe --get --data-urlencode "query=count(${metric})" "${PROM}/api/v1/query" || true)"
  if ! grep -q '"status":"success"' <<<"$result"; then
    fail "${label}: Prometheus could not evaluate count(${metric})"
  elif grep -q '"result":\[\]' <<<"$result"; then
    note "${label}: no series yet (${metric})"
  else
    value="$(sed -n 's/.*"value":\[[^,]*,"\([^"]*\)".*/\1/p' <<<"$result")"
    pass "${label}: ${value} series (${metric})"
  fi
done
printf '\n'

# ===========================================================================
log '8. Loki and Tempo are accepting'
# ===========================================================================
if grep -q 'ready' <<<"$(probe "${LOKI}/ready" || true)"; then
  pass 'Loki is ready'
else
  fail 'Loki is not ready'
fi
if grep -q 'ready' <<<"$(probe "${TEMPO}/ready" || true)"; then
  pass 'Tempo is ready'
else
  fail 'Tempo is not ready'
fi

# Are log lines actually arriving? Alloy reads through the Kubernetes API
# (ADR-047 §3), which is the part most likely to be refused by RBAC — and the
# symptom is an empty Logs panel rather than an error.
labels="$(probe "${LOKI}/loki/api/v1/labels" || true)"
if grep -q '"namespace"' <<<"$labels" && grep -q '"app"' <<<"$labels"; then
  pass 'Loki has the labels Alloy sets (namespace, app)'
  streams="$(probe --get --data-urlencode 'query={namespace="'"$APP_NS"'"}' \
    --data-urlencode 'limit=1' "${LOKI}/loki/api/v1/query_range" || true)"
  if grep -q '"values":\[\[' <<<"$streams"; then
    pass "Loki holds log lines from the ${APP_NS} namespace"
  else
    note "no log lines from ${APP_NS} yet — nothing is deployed there, or Alloy"
    note 'has only just started. JeigerLogShippingStopped is the alert for this.'
  fi
else
  fail "Loki has no namespace/app labels: Alloy is not shipping. Its ServiceAccount
        needs pods and pods/log — see values/alloy.values.yaml."
fi

# The ruler (TASK-108z). Loki validates LogQL when it LOADS a rule file, not when
# the ConfigMap is applied, so the only proof the Sentinel alerts exist is the
# ruler's own list: a missing `loki_rule` label, a wrong sidecar folder or a parse
# error all look the same from kubectl — an empty list here.
loki_rules="$(probe "${LOKI}/loki/api/v1/rules" || true)"
for alert in JeigerSentinelTilt JeigerSentinelQuorumLost JeigerSentinelSdownFlapping; do
  if grep -q "alert: ${alert}$" <<<"$loki_rules"; then
    pass "Loki rule loaded: ${alert}"
  else
    fail "Loki rule NOT loaded: ${alert}. Check the loki-rules-sentinel ConfigMap
        carries loki_rule, and the sidecar folder is /rules/fake (values/loki.values.yaml)."
  fi
done
printf '\n'

# ===========================================================================
# --pins
# ===========================================================================
if ((PINS)); then
  log '9. the exporter pins agree across the two versions.env files'
  # `infra/observability/versions.env` and `infra/k8s/data/versions.env` both carry
  # these, deliberately — neither directory sources the other's private library.
  # A silent divergence means the scrape port and the exporter port are different
  # numbers, which produces a target that is permanently down.
  data_versions="${OBS_DIR}/../k8s/data/versions.env"
  for name in REDIS_EXPORTER_IMAGE REDIS_EXPORTER_PORT \
    OPENSEARCH_EXPORTER_IMAGE OPENSEARCH_EXPORTER_PORT \
    JMX_EXPORTER_IMAGE_NAME JMX_EXPORTER_IMAGE_TAG JMX_EXPORTER_PORT \
    POSTGRES_METRICS_PORT; do
    theirs="$(sed -n "s/^${name}=\"\\(.*\\)\"$/\\1/p" "$data_versions" | head -1)"
    ours="${!name-}"
    if [[ -n $theirs && $theirs == "$ours" ]]; then
      pass "${name} agrees"
    else
      fail "${name} differs: observability='${ours}' data='${theirs}'"
    fi
  done
  printf '\n'
fi

# ===========================================================================
# --disk
# ===========================================================================
if ((DISK)); then
  log '10. what PDD 17s disk alert actually rests on'
  # THIS CHECK EXISTS BECAUSE IT ALREADY FOUND SOMETHING. P40 first built the disk
  # alert on `kubelet_volume_stats_available_bytes`, on the argument that a
  # `local-path` PersistentVolume IS a directory on the node, so the kubelet's
  # number and the node filesystem's are the same. That argument let the whole
  # stack stay `restricted` with no privileged pod anywhere.
  #
  # It was false, and this is the check that said so: there are no
  # `kubelet_volume_stats_*` series at all. The kubelet's summary API explains it —
  # of thirteen pods, twelve report volume statistics and NOT ONE VOLUME CARRIES A
  # `pvcRef`, because local-path provisions `hostPath` PersistentVolumes and the
  # kubelet's hostPath plugin implements no metrics provider.
  #
  # So the alert moved to node-exporter (ADR-047 section 4) and this section now
  # checks the metric it depends on, plus the one claim still worth re-testing: that
  # the filesystem node-exporter reports is the one the stores write into.
  disk="$(probe --get \
    --data-urlencode 'query=count(node_filesystem_avail_bytes{fstype!~"tmpfs|devtmpfs|overlay|squashfs|iso9660"})' \
    "${PROM}/api/v1/query" || true)"
  if grep -q '"result":\[\]' <<<"$disk" || ! grep -q '"status":"success"' <<<"$disk"; then
    fail 'no node_filesystem_avail_bytes series. PDD 17s disk alert has nothing to
        alert on, and neither JeigerVolumeAlmostFull nor JeigerVolumeFillingUp can
        fire. JeigerDiskMetricsAbsent is the alert for this state; check the
        node-exporter DaemonSet in observability-node and that Prometheus has egress
        to :9100 (20-network-policies.yaml, allow-egress-apiserver).'
  else
    count="$(sed -n 's/.*"value":\[[^,]*,"\([0-9.e+]*\)".*/\1/p' <<<"$disk")"
    pass "node_filesystem_avail_bytes covers ${count} filesystem(s) — the disk alert has data"
  fi

  # Is the local-path directory on a filesystem node-exporter reports? If
  # `local-path` were moved to a mount node-exporter excludes, the alert would have
  # data and be watching the wrong disk — which is the same class of failure as
  # before, one level down.
  lp_path="$(kube -n kube-system get configmap local-path-config \
    -o jsonpath='{.data.config\.json}' 2>/dev/null |
    sed -n 's/.*"paths":\[\"\([^"]*\)\".*/\1/p' | head -1 || true)"
  note "local-path stores volumes under: ${lp_path:-unknown (assuming /var/lib/rancher/k3s/storage)}"
  mounts="$(probe --get \
    --data-urlencode 'query=node_filesystem_avail_bytes{fstype!~"tmpfs|devtmpfs|overlay|squashfs|iso9660"}' \
    "${PROM}/api/v1/query" || true)"
  reported="$(grep -o '"mountpoint":"[^"]*"' <<<"$mounts" | sed 's/.*:"//;s/"//' | sort -u | tr '\n' ' ')"
  note "node-exporter reports these mountpoints: ${reported:-none}"
  # The claim worth testing is not "there is a `/`" — it is that ONE OF THE
  # REPORTED FILESYSTEMS CONTAINS THE DIRECTORY THE STORES WRITE INTO. On the
  # Contabo VPS the answer is `/`. Inside the k3s-in-Docker cluster this script is
  # verified against, the container's own `/` is an `overlay` (excluded above,
  # deliberately — an overlay's free bytes are not a disk's) and the answer is
  # `/var/lib/rancher/k3s`, which is a parent of the local-path directory and
  # therefore the very filesystem that fills up. Asserting `/` specifically failed
  # that cluster while the alert was in fact watching exactly the right disk.
  lp_dir="${lp_path:-/var/lib/rancher/k3s/storage}"
  covering=''
  for mp in $reported; do
    # A mountpoint covers the path if it IS the path or is a parent of it. The
    # trailing slash is what stops `/var` from matching `/variable`.
    if [[ $lp_dir == "$mp" || $lp_dir == "${mp%/}/"* ]]; then
      # Deepest wins — with nested mounts only the innermost is the real device.
      if ((${#mp} > ${#covering})); then covering="$mp"; fi
    fi
  done
  if [[ -n $covering ]]; then
    pass "the filesystem mounted at '${covering}' contains ${lp_dir} — the alert watches the disk the stores fill"
  else
    fail "no reported filesystem contains ${lp_dir}. The disk alert has data and is
        watching a disk the stores do not use, which reads exactly like a working
        alert. Either local-path was moved onto a mount node-exporter excludes, or
        the exclusion list in alerts/datastores.rules.yaml drops it."
  fi
  printf '\n'
fi

# ===========================================================================
# --trace
# ===========================================================================
if ((TRACE)); then
  log '11. trace search by eventId (PDD §17)'
  # PDD §17: "Traces propagate eventId, gameId, userId (hashed) as span attributes
  # for end-to-end debugging of invitation -> game -> settlement."
  #
  # WHAT IS PROVEN AND WHAT IS NOT, said plainly. This pushes a span carrying
  # `jeiger.event_id` through the real collector to the real Tempo and searches it
  # back out with TraceQL. So the PIPELINE — the attribute surviving the collector's
  # processors, Tempo's attribute index, the query — is proven for exactly the key
  # PDD §17 names.
  #
  # What is not proven is an application CALL SITE, because there is none yet:
  # `setTraceEventId` exists in apps/api/src/telemetry/span-attributes.ts and
  # nothing calls it. `events` rows arrive in P43, games in P58/P59. The `user_hash`
  # attribute IS set on every authenticated request as of P40, so that one has a
  # real call site — `RequestTelemetryInterceptor`.
  event_id="verify-$(date +%s)-$RANDOM"
  now_ns="$(date +%s)000000000"
  end_ns="$(($(date +%s) + 1))000000000"

  # A minimal OTLP/HTTP span. Written inline rather than generated, so what is sent
  # is visible in the file that sends it.
  span_json='{"resourceSpans":[{"resource":{"attributes":[
    {"key":"service.name","value":{"stringValue":"obs-verify"}},
    {"key":"k8s.namespace.name","value":{"stringValue":"'"${APP_NS}"'"}}]},
    "scopeSpans":[{"scope":{"name":"obs-verify"},"spans":[{
      "traceId":"'"$(od -An -tx1 -N16 /dev/urandom | tr -d ' \n')"'",
      "spanId":"'"$(od -An -tx1 -N8 /dev/urandom | tr -d ' \n')"'",
      "name":"verify.trace-search","kind":1,
      "startTimeUnixNano":"'"${now_ns}"'","endTimeUnixNano":"'"${end_ns}"'",
      "attributes":[{"key":"jeiger.event_id","value":{"stringValue":"'"${event_id}"'"}}]
    }]}]}]}'

  if probe -X POST -H 'Content-Type: application/json' \
    --data "$span_json" "${COLLECTOR}:4318/v1/traces" >/dev/null; then
    pass "pushed a span with jeiger.event_id=${event_id} through the collector"
  else
    fail 'the collector refused the span. If this fails, nothing else about tracing
        works either — check the otel-collector pod and its OTLP port.'
  fi

  # Tempo indexes on flush, so the span is not searchable the instant it arrives.
  # A poll rather than a sleep, so the check is as fast as the cluster allows and
  # does not silently pass on a slow one.
  found=0
  for _ in $(seq 1 30); do
    hit="$(probe --get --data-urlencode "q={ .jeiger.event_id = \"${event_id}\" }" \
      "${TEMPO}/api/search" || true)"
    if grep -q '"traceID"' <<<"$hit"; then
      found=1
      break
    fi
    sleep 5
  done
  if ((found)); then
    pass 'Tempo answers a TraceQL search on .jeiger.event_id'
    note "query: { .jeiger.event_id = \"${event_id}\" }"
  else
    fail 'Tempo never returned the span for its jeiger.event_id after 150s.
        The attribute may be being dropped by the collector (check
        `attributes/redact` in values/otel-collector.values.yaml) or Tempo may not
        have flushed. PDD §17s "end-to-end debugging" depends on this query.'
  fi
  printf '\n'
fi

# ===========================================================================
# --redaction
# ===========================================================================
if ((REDACTION)); then
  log '12. pino -> Loki, with PII redaction'
  # The P40 prompt: "pino -> Loki with PII redaction verified". `redaction.ts`
  # applies `redact.paths` at SERIALISATION time, so a redacted value never reaches
  # the transport — but that is a claim about a library's configuration, and this
  # is where it is checked against what is actually stored.
  #
  # WHERE THE SECRET IS PUT MATTERS, and the first version of this check got it
  # wrong. It posted a password in a JSON body to `/auth/login`, on the reasoning
  # that a whole request body in an error log is the failure `redaction.ts` exists to
  # prevent. But pino's request serialiser logs `req.query`, `req.params` and an
  # allow-list of headers — NOT the body — so nothing was redacted, nothing was
  # leaked, and the check proved neither. It reported a pass.
  #
  # So the secret goes somewhere that is genuinely logged and genuinely on
  # `REDACT_PATHS`: `req.query.password`, and an `Authorization` header alongside it.
  # Those two are different entries in `redaction.ts` (a wildcard container and an
  # enumerated header), so one request exercises both shapes.
  secret="verify-secret-$(date +%s)-$RANDOM"
  api_base=''
  driven=0
  if ! api_base="$(api_core_base)"; then
    fail "there is no api-core Service in ${APP_NS}. This check needs a running API
        — nothing else can put a password into a log line — so it is a FAILURE to
        run rather than a pass. Deploy api-core (on a laptop that is
        infra/release/local/rehearse.sh) and run it again."
  elif ! start_app_probe; then
    fail "could not start ${APP_PROBE} in ${APP_NS}. The call to api-core has to come
        from inside the app namespace — see the probe template's header — so without
        it this check cannot run."
  else
    note "api-core discovered at ${api_base}"
    # A 400 is the expected answer (`forbidNonWhitelisted` rejects the unknown
    # parameter) and is beside the point: the request is logged either way, which is
    # what this measures.
    if app_probe -o /dev/null \
      -H "Authorization: Bearer ${secret}" \
      "${api_base}/api/v1/search?q=redaction-probe&password=${secret}"; then
      note 'the API answered; the secret was in req.query.password and in Authorization'
      driven=1
    else
      fail 'api-core has a Service but did not answer. Until it does, neither half of
        this check means anything.'
    fi
  fi

  # Give Alloy a moment to read and push, then ask Loki for the literal.
  sleep 20
  hits="$(probe --get --data-urlencode "query={namespace=\"${APP_NS}\"} |= \`${secret}\`" \
    --data-urlencode 'limit=5' "${LOKI}/loki/api/v1/query_range" || true)"
  if grep -q '"values":\[\[' <<<"$hits"; then
    fail "THE SECRET REACHED LOKI. A value sent as a password was found in a log
        line. That is a redaction failure, not a configuration preference — check
        apps/api/src/logging/redaction.ts and whether the field name is covered."
    printf '%s\n' "$hits" | head -3 | sed 's/^/          /' >&2
  else
    pass 'the posted password does not appear anywhere in Loki'
  fi

  # The other half: prove redaction is HAPPENING rather than that nothing was
  # logged at all. An absent secret and an absent log line look identical.
  censored="$(probe --get \
    --data-urlencode "query={namespace=\"${APP_NS}\", app=\"api-core\"} |= \`[redacted]\`" \
    --data-urlencode 'limit=5' "${LOKI}/loki/api/v1/query_range" || true)"
  if grep -q '"values":\[\[' <<<"$censored"; then
    pass 'log lines containing [redacted] are present — redaction is active, not absent'
  elif ((driven)); then
    # THE CHECK ABOVE IS VACUOUS IF THIS ONE FAILS, so when a request WAS driven
    # this is a failure rather than a note. An absent secret means nothing unless
    # something reached Loki at all, and that is precisely the confusion the
    # earlier version of this section fell into: it reported "the API did not
    # answer" and then passed.
    fail "a request carrying a password was answered by api-core and NO log line
        containing [redacted] reached Loki. So 'the secret is not in Loki' above
        proves nothing: either the request was not logged, or Alloy is not
        shipping ${APP_NS}. Check JeigerLogShippingStopped, the Alloy pipeline's
        namespace keep-list in config/alloy.alloy, and that REDACT_PATHS still
        covers req.query.password and req.headers.authorization."
  else
    note 'no [redacted] markers found, and no request was driven — so the check'
    note 'above is vacuous. test/redaction.test.ts proves the paths offline.'
  fi
  printf '\n'
fi

# ===========================================================================
# --burst
# ===========================================================================
if ((BURST)); then
  log '13. a synthetic 5xx burst, and the burn-rate alert'
  # The P40 acceptance criterion: "synthetic 5xx burst triggers the burn-rate alert
  # in staging".
  #
  # THIS IS DONE IN TWO STAGES, AND THE REASON IS A FINDING RATHER THAN A
  # CONVENIENCE. Stage one drives real traffic at api-core and measures what comes
  # back. Stage two only runs if stage one produced no server error, and it exists
  # because on this build **nothing does**: every malformed input that was tried —
  # unparseable JSON, an array where an object is wanted, a null body, a cursor that
  # is not base64, a 20-digit limit, a bad percent-escape, an empty
  # `Idempotency-Key`, a POST to a GET route — is answered 400, 404 or 200. The API
  # validates its boundary, which is the behaviour CLAUDE.md asks for and is the
  # reason a 5xx cannot simply be requested.
  #
  # The honest alternative to inventing a `/deep-failure-probe` route in production
  # code, or to breaking a data store on a live cluster, is to split the claim:
  #
  #   · **api-core emits the SLO metric, with the right service name and status
  #     attribute** — proven by section 7 against real traffic.
  #   · **a 5xx in that metric drives the alert to firing and reaches a human** —
  #     proven here, by pushing the metric through the REAL collector, so the real
  #     recording rules, the real alert expressions, the real `for:` and the real
  #     Alertmanager routing all participate.
  #
  # What is left inferred is only that api-core labels a 500 `5xx` in the same
  # metric it labels a 200 — the same instrumentation, the same code path.
  # `--fail-route` (OBS_BURST_ROUTE) is how an operator who HAS a genuinely failing
  # route makes stage one sufficient on its own.
  readonly BURST_ROUTE="${OBS_BURST_ROUTE:-/api/v1/does-not-exist}"
  readonly BURST_COUNT="${OBS_BURST_COUNT:-200}"
  api_base=''
  if ! api_base="$(api_core_base)"; then
    fail "there is no api-core Service in ${APP_NS}. A burn-rate alert is driven by
        real 5xx from a real API, so stage one cannot run without one."
  elif ! start_app_probe; then
    fail "could not start ${APP_PROBE} in ${APP_NS}; the burst has to originate
        inside the app namespace."
    api_base=''
  else
    note "api-core discovered at ${api_base}"
  fi

  # What the SLI reads before anything is sent, on exactly the selector the
  # recording rules use — so a zero here and a zero afterwards distinguishes "the
  # burst did nothing" from "the metric is not being collected at all".
  before="$(probe --get --data-urlencode \
    "query=sum(increase(http_server_request_duration_seconds_count{service_name=\"jeiger-api-core\",http_response_status_code=~\"5..\"}[5m]))" \
    "${PROM}/api/v1/query" || true)"
  before_n="$(printf '%s' "$before" | grep -oE '"value":\[[^]]*\]' | grep -oE '"[0-9.e+-]+"$' | tr -d '"' || true)"
  note "5xx in the last 5m before the burst: ${before_n:-0 (no series yet)}"

  server_errors=0
  if [[ -n $api_base ]]; then
    log "stage 1: ${BURST_COUNT} requests to ${BURST_ROUTE}"
    # A shell loop in the probe pod rather than k6: this needs a few hundred
    # requests, not a load profile.
    codes="$(kube -n "$APP_NS" exec "$APP_PROBE" -- sh -c "
      i=0
      while [ \$i -lt ${BURST_COUNT} ]; do
        curl -s -o /dev/null -w '%{http_code}\n' --max-time 5 '${api_base}${BURST_ROUTE}' || true
        i=\$((i+1))
      done
    " 2>/dev/null || true)"
    printf '%s' "$codes" | sort | uniq -c | sed 's/^/        /'
    server_errors="$(printf '%s' "$codes" | grep -c '^5' || true)"
    if ((server_errors)); then
      pass "the burst produced ${server_errors} server error(s) — the SLI is being fed real 5xx"
    else
      note "no 5xx: every response was 4xx or 2xx. api-core validates its boundary,"
      note 'so stage 2 injects the metric through the real collector instead.'
    fi
  fi

  # Stage 2. One OTLP histogram carrying the SLO metric's own name and the resource
  # attribute the rules select on, so what Prometheus stores is the same series the
  # recording rules read. Pushed repeatedly, because the collector's
  # `metric_expiration` is 5m and the alert's `for:` is 2m.
  # A CUMULATIVE COUNTER HAS TO GO UP. The first version of this pushed the same
  # `count` every time, and `rate()` of a constant is zero — so the SLI stayed NaN
  # (0/0) and the alert correctly never fired. The total grows by BURST_COUNT on
  # every push, and `startTimeUnixNano` is pinned to the first one, because a start
  # time that moves with the sample reads as a counter reset on every scrape.
  burst_total=0
  burst_start_ns="$(date +%s)000000000"
  push_5xx() {
    local now_ns
    now_ns="$(date +%s)000000000"
    burst_total=$((burst_total + BURST_COUNT))
    probe -o /dev/null -X POST -H 'Content-Type: application/json' \
      --data '{"resourceMetrics":[{"resource":{"attributes":[
        {"key":"service.name","value":{"stringValue":"jeiger-api-core"}},
        {"key":"k8s.namespace.name","value":{"stringValue":"'"${APP_NS}"'"}}]},
        "scopeMetrics":[{"scope":{"name":"obs-verify"},"metrics":[{
          "name":"http.server.request.duration","unit":"s",
          "histogram":{"aggregationTemporality":2,"dataPoints":[{
            "startTimeUnixNano":"'"${burst_start_ns}"'","timeUnixNano":"'"${now_ns}"'",
            "count":"'"${burst_total}"'","sum":'"${burst_total}"',
            "bucketCounts":["'"${burst_total}"'","0"],"explicitBounds":[1],
            "attributes":[
              {"key":"http.response.status_code","value":{"intValue":500}},
              {"key":"http.request.method","value":{"stringValue":"GET"}}]
          }]}}]}]}]}' \
      "${COLLECTOR}:4318/v1/metrics"
  }

  if ((server_errors == 0)); then
    log 'stage 2: pushing the SLO metric with status_code=500 through the collector'
    if push_5xx; then
      pass 'the collector accepted an http.server.request.duration point with status 500'
    else
      fail 'the collector refused the OTLP metric. Nothing below can work either —
        check the otel-collector pod and its 4318 listener.'
    fi
  fi

  # Two scrape intervals for the collector to export and Prometheus to scrape, then
  # `for: 2m` on the alert. Polled rather than slept, and re-pushed each time so the
  # series does not expire out from under the rule.
  # TEN MINUTES, NOT SIX, AND THE ARITHMETIC IS WHY. Four things happen in series
  # before this alert can fire, and the first version of this check budgeted for two
  # of them: the collector has to export the new value (30s scrape), Prometheus has
  # to scrape it twice before `rate()` has a slope, the SLI RECORDING rule has to
  # evaluate (its own interval) and only then does the alert read that recorded
  # series and start its `for: 2m`. Six minutes caught it mid-ramp — the alert was
  # `pending`, the run reported a failure, and the alert fired a minute later.
  log 'waiting for JeigerApiErrorBudgetBurnFast (up to 10 minutes)'
  fired=0
  for _ in $(seq 1 60); do
    # THE `ALERTS` SERIES, NOT `/api/v1/alerts`. Prometheus publishes a time series
    # for every alert in every state, so `alertstate="firing"` is an exact match
    # made by the query engine. The obvious alternative — grepping the JSON — is
    # what this did first, and it reported a FAILURE on an alert that was firing:
    # `"state"` lives outside the `labels` object, so an expression anchored on
    # `"alertname"` and bounded by `[^}]*` stops at the end of the labels and never
    # sees it. A check for an alert that cannot see the alert is the worst kind.
    state="$(probe --get --data-urlencode \
      'query=ALERTS{alertname="JeigerApiErrorBudgetBurnFast",alertstate="firing"}' \
      "${PROM}/api/v1/query" || true)"
    if grep -q '"status":"success"' <<<"$state" &&
      ! grep -q '"result":\[\]' <<<"$state"; then
      fired=1
      break
    fi
    ((server_errors == 0)) && push_5xx >/dev/null 2>&1
    sleep 10
  done

  if ((fired)); then
    pass 'JeigerApiErrorBudgetBurnFast is FIRING'
    ((server_errors)) ||
      note 'from an injected metric: the rules, the expressions, the for: and the
        routing below are real; api-core own error path is what section 7 covers.'
    # And did it route? A firing alert Alertmanager never received is a page nobody
    # gets, which is the failure the whole notification path exists to prevent.
    routed=0
    for _ in $(seq 1 12); do
      if grep -q 'JeigerApiErrorBudgetBurnFast'         <<<"$(probe "${ALERTMANAGER}/api/v2/alerts" || true)"; then
        routed=1
        break
      fi
      sleep 10
    done
    if ((routed)); then
      pass 'Alertmanager received it (group_wait is 30s, so this is the real path)'
    else
      fail 'the alert is firing in Prometheus and did NOT reach Alertmanager.'
    fi
  else
    fail 'JeigerApiErrorBudgetBurnFast did not fire.
        Check, in order: does count(http_server_request_duration_seconds_count)
        have series (section 7)? Does it carry service_name="jeiger-api-core" —
        the chart sets OTEL_SERVICE_NAME to jeiger-<name>, and selecting
        "api-core" matches nothing? Is jeiger:api_error_ratio:rate1h above
        0.0144? Prometheus -> Alerts shows the expression and its value.'
  fi
  printf '\n'
fi

# ===========================================================================
printf '%s\n' '--------------------------------------------------------------'
printf 'PASS %d   FAIL %d\n' "$PASS" "$FAIL"
printf '%s\n\n' '--------------------------------------------------------------'
((FAIL == 0)) || exit 1
