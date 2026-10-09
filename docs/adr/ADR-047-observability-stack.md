# ADR-047 — One observability namespace for both environments, metrics bridged through the collector, a disk alert that had to be rebuilt after its premise was measured, and a test that fails when a panel and an instrument disagree

- **Status:** Accepted
- **Date:** 2026-09-13
- **Task:** P40 · TASK-040
- **Refs:** PDD §17 (Observability) · PRD §8 (Availability, Observability) ·
  CLAUDE.md (Kubernetes, Security & infrastructure, Data) · ADR-010 (why the OTel
  SDK rather than `@nestjs/observe`) · ADR-043 (the cluster and its Pod Security
  Standards) · ADR-044 (the stores, and `local-path`) · ADR-045 (the chart that
  exports) · PRD §12 questions 186, 205–209 ·
  `infra/observability/`, `infra/k8s/data/base/{cassandra,redis,opensearch-exporter}`,
  `apps/api/src/telemetry/`, `apps/api/test/infra/observability.test.ts`

## Context

Three places in the repository already committed to this work and could not finish
without it.

`infra/helm/jeiger/values.yaml:80` had pointed every deployable at
`http://otel-collector.observability.svc.cluster.local:4318` since P38, with the
comment _"P40 · TASK-040 deploys it; until then exports fail and are logged by the
SDK"_. `apps/api/src/telemetry/otel.ts` said _"P40 adds the Prometheus exporter
behind the collector and the dashboards that read it"_. And
`infra/helm/jeiger/templates/scaledobject.yaml` chose KEDA over
`prometheus-adapter` partly because _"an exporter publishing BullMQ depth … does
not exist at all"_.

So the platform was fully instrumented and completely invisible. Worse:
`apps/api/src/telemetry/span-attributes.ts` had exported `setTraceEventId`,
`setTraceGameId` and `setTraceUserHash` since P04 and **nothing called any of
them**, so PDD §17's closing sentence — _"Traces propagate `eventId`, `gameId`,
`userId` (hashed) as span attributes"_ — was a helper with no call site.

PDD §17 is a table of seven dashboards and four alert families. Six decisions in
building it were not obvious, and each is one somebody will want the reason for
later.

---

## 1. One `observability` namespace, not a `prod-obs`/`staging-obs` pair

**Decision.** A single namespace, `jeiger.com/tier: platform`, alongside
`cert-manager` and `keda`. One Prometheus, one Alertmanager, one Grafana, one Tempo,
one Loki serving both environments, separated by the `k8s_namespace_name` label.

**This answers PRD §12 q186**, which P36 left open: _"whether P40's observability
stack wants a third pair (`prod-obs`?) on the same pattern or a namespace of its
own"_.

**Why.** Every metric and every span already carries `k8s.namespace.name`, so the
separation exists whether or not the namespaces do — and a second copy would double
the cost of the one component on this cluster whose job is _correlation_. "Did
staging show this before production did?" is a query against one Prometheus and an
impossibility across two.

It is also the name the rest of the repository already assumed: eight ConfigMaps and
two committed Helm snapshots name `otel-collector.observability.svc.cluster.local`.

**The cost, and how it is managed.** `01-install.sh` takes an environment argument
for two things only — which _sizing_ file to use, and which environment's store
scrapes to render. That makes it possible to run it twice with different arguments
and accidentally shrink a production Prometheus to staging's memory and retention.
So the namespace carries a `jeiger.com/observability-sizing` label and the script
**refuses** to downsize, naming `--scrapes-only` as what the operator probably
meant. A cluster running both environments gets both sets of scrapes and one stack.

**`deployment_environment_name` is not the environment, and that trap is worth
naming.** `otel.ts` sets it from `NODE_ENV`, which is `production` in staging too.
Every dashboard variable and every SLO rule uses `k8s_namespace_name`, and the
README, the dashboards and this ADR all say so, because a panel filtered on the
plausible-looking label is empty on a working cluster.

---

## 2. Metrics reach Prometheus through the collector, not a `/metrics` route

**Decision.** `apps/api` pushes OTLP to the collector; the collector's `prometheus`
exporter republishes on `:8889`; Prometheus scrapes that through a ServiceMonitor
this repository writes.

**Why not the two alternatives.** A `/metrics` route on the API would be a second
HTTP surface on the pod that serves the platform, with its own authorisation
question and its own place in the `can()` pipeline to get wrong. Prometheus's
remote-write receiver would open a write endpoint inside the cluster for a single
reader. The collector is where sampling and PII redaction already live, so it is one
place to change when the next PII-shaped attribute appears — and it is what
`otel.ts` has anticipated since P04.

**What made this fiddly, and is worth writing down.**

`resource_to_telemetry_conversion: {enabled: true}` — the option every guide names —
is **deprecated in collector 0.160** and says so at boot: _"resource_to_telemetry_conversion
is deprecated; use resource_constant_labels instead"_. The replacement takes a
wildcard allow-list, which is strictly better than what was planned: the five
resource attributes worth having as labels are named, and a `resource` processor
that would have pruned the rest is unnecessary.

That allow-list is load-bearing rather than tidy. Measured against a real collector
with one pushed metric: without it, `process_command_args="node dist/main.js"` — the
full argv — becomes a label on **every series the platform produces**, and
`telemetry_sdk_version` becomes one that changes on an SDK bump and breaks every
recorded query. With it, the full resource is still available on `target_info`,
which is where it belongs.

The exporter also maps `service.name` → `job` and `service.instance.id` →
`instance` per the OTLP-to-Prometheus specification, so the bridge's ServiceMonitor
sets `honorLabels: true` — the exporter's values describe the _application_, and the
operator's describe the collector. For the same reason it drops `pod`, `container`
and `endpoint`, which on that endpoint name the collector's pod and would make a
three-replica API look like one. `instance` and `job` are deliberately kept: dropping
`instance` would make two collector replicas write the same series and every scrape
be rejected as a duplicate.

---

## 3. Alloy reads logs through the Kubernetes API, as a Deployment

**Decision.** `loki.source.kubernetes`, one Deployment, no hostPath.

**Why.** The conventional log collector is a DaemonSet that tails `/var/log/pods`
through a hostPath mount. Every namespace on this cluster enforces the `restricted`
Pod Security Standard (ADR-043), which rejects hostPath outright — and the one
exemption that exists, `nginx-ingress` at `privileged`, is there because hostPorts
are how a real client IP reaches NGINX and the per-IP throttle buckets and
`auth.otp_max_per_ip_per_hour` are security controls that collapse without it. A log
collector has no comparable claim.

**The cost.** API-server load proportional to the number of containers, and a small
risk of gaps during an API-server restart. Both are acceptable on a five-node fleet
and both are recorded in PRD §12.

**One thing this forced.** The Alloy chart renders `configMap.content` through
Helm's `tpl`, and the pipeline contains a _Go_ template — it has to, to turn pino's
numeric log level into a word. Helm parses it first and fails
(`error calling tpl: unexpected "\" in operand`). Escaping it into submission would
leave a config nobody can read, so the pipeline is a file, `config/alloy.alloy`,
which `01-install.sh` turns into a ConfigMap with `--from-file`. It is also then a
file an editor can highlight.

---

## 4. node-exporter, in a `privileged` namespace of its own — after the first design was measured and failed

**Decision.** `prometheus-node-exporter` runs in **`observability-node`**, the only
namespace besides `nginx-ingress` that does not enforce `restricted`.
`JeigerVolumeAlmostFull` and `JeigerVolumeFillingUp` are built on
`node_filesystem_avail_bytes`.

**This section records a reversal, and the reversal is the useful part.**

P40 first shipped node-exporter **disabled**, and the argument was a good one. It
needs `hostPID: true`, `hostNetwork: true` and a hostPath mount of `/` — all three
rejected at `baseline`, let alone `restricted` — so running it means a `privileged`
namespace, and that exemption had been earned once, by the ingress controller,
because hostPorts are how a real client IP reaches NGINX and the per-IP throttle
buckets are a security control. A node CPU graph does not clear that bar.

And there appeared to be no need: storage is `local-path` (ADR-044), so a
PersistentVolume **is** a directory on the node, and
`kubelet_volume_stats_available_bytes` — from the kubelet, no exporter — should
therefore report the very filesystem that fills up and kills the database. PDD
§17's "disk" could be alerted on with nothing privileged anywhere.

**That premise was written down as an assumption and given a check rather than a
paragraph.** The check — `02-verify.sh --disk`, named `--pvc-assumption` while that
was what it tested — compared the two numbers and failed if they diverged. On its
first run against a real cluster it found something better: **there are no
`kubelet_volume_stats_*` series at all.** The
kubelet's summary API says why — of thirteen pods, twelve report volume statistics
and **not one volume carries a `pvcRef`**. local-path provisions `hostPath`
PersistentVolumes, the kubelet's hostPath plugin implements no metrics provider, and
PVC-level statistics therefore do not exist on this cluster and cannot be made to.

So the disk alert had nothing to alert on. **An alert that can never fire**, which
is precisely the failure the rest of this ADR is built to prevent — and it would
have shipped looking exactly like a working one.

node-exporter is the only source of a node filesystem metric, so it is back.
Contained rather than accommodated:

- **One namespace, one workload.** `observability` stays `restricted`, so
  Prometheus, Grafana, Alertmanager, Tempo, Loki and the collector are untouched.
  `02-verify.sh` asserts that node-exporter is in `observability-node`, that the
  namespace really is `privileged`, and that **nothing else is scheduled there** —
  because an exemption that gains a second tenant has become a habit.
- **`audit` and `warn` stay at `baseline`**, below `enforce`, so the deviation keeps
  reporting itself at apply time. The same arrangement `nginx-ingress` uses, for the
  same reason.
- **Prometheus reaches it by address, not by namespace.** node-exporter runs
  `hostNetwork`, so its endpoint is the node's IP — inside the private ranges rather
  than the pod CIDR — and `allow-egress-apiserver` gains port 9100.
- **A third `absent()` guard.** `JeigerDiskMetricsAbsent` fires if
  `node_filesystem_avail_bytes` ever goes the way `kubelet_volume_stats_*` did. This
  metric has now been wrong once; the guard is not theoretical.

**What the reversal cost, and what it bought.** The cost is a second `privileged`
namespace — a real reduction in the cluster's security posture, and the reason this
section is long. What it bought is that PDD §17's disk alert can fire, plus the four
node signals the first design listed as "genuinely lost": load, per-device I/O,
network saturation, and the root filesystem of a node with no JEIGER PVC on it. The
chart's own `node` and `nodeExporter*` rule groups came back with it, which is
upstream alerting this platform would otherwise have had to write.

PRD §12 q206 carries what is still open: whether the exemption should be given back
once a CSI driver arrives and PVC statistics start working.

---

## 5. Exporters live beside their store; the objects that scrape them do not

**Decision.** The Redis and Cassandra exporters are **sidecars** in their
StatefulSets; the OpenSearch exporter is a Deployment in `<env>-data`; PostgreSQL
needs none. The ServiceMonitors and PodMonitors that scrape all four live in
`infra/observability`.

**Why the exporters are there.** Forced, not chosen. An exporter needs the store's
password, a password is a Secret in `<env>-data`, and **a Secret cannot be read
across namespaces**. Cassandra's is stronger still: its JMX is `LOCAL_JMX=yes`,
bound to 127.0.0.1 with no authentication, and a sidecar shares the pod's network
namespace — so the exporter reaches it and nothing outside the pod does. Exposing
JMX over the network to scrape it from elsewhere would be an unauthenticated
remote-code-execution surface on the store holding every message and every swipe.

**Why the monitors are not.** `ServiceMonitor` and `PodMonitor` are CRDs installed
from `infra/observability`. Putting them in the data layer's kustomize build would
make `infra/k8s/data/02-deploy.sh` fail on a cluster with no observability stack.
This split is the only one with no ordering constraint in either direction: deploy
the stores first or the stack first, and the second to arrive starts working. It is
also why `enablePodMonitor` on the CloudNativePG `Cluster` **stays `false`** and
JEIGER writes its own PodMonitor selecting the same pods.

**Three consequences worth recording.**

JEIGER now maintains a **second** image, `infra/k8s/data/images/jmx-exporter.Dockerfile`.
There is no Cassandra exporter to install; the standard reader is Prometheus's
`jmx_exporter` jar, and `bitnami/jmx-exporter` publishes only `latest` — the same
problem ADR-044 §3 hit with Bitnami's PostgreSQL images, verified the same way.

OpenSearch gained a **fourth account**, `jeiger_metrics`, with `cluster:monitor/*`
and `indices:monitor/*` and no `indices:data/read/*`. Adding
`cluster:monitor/nodes/stats` to `jeiger_api` would have been one line and would
have left a metrics scraper holding a credential that can read every profile.

The Cassandra metric **names are JEIGER's own**, defined by
`base/cassandra/jmx-exporter-config.yaml`. Nothing upstream would notice if they
and the dashboards stopped agreeing, so `JeigerCassandraMetricsAbsent` exists for
exactly that — as does `JeigerPostgresMetricsAbsent`, for the one other family whose
name could not be verified against a live exporter.

---

## 5a. Two of the five charts had moved house, and only the registry said so

**Decision.** Tempo and Loki are installed from **`grafana-community/helm-charts`**;
Alloy stays on `grafana/helm-charts`. Not a version bump — a different repository.

**Why.** Found by installing them, not by reading about them:

`grafana/tempo` carries `deprecated: true` and prints
`level=WARN msg="this chart is deprecated"` on install. Its README: the chart moved
to grafana-community, and _"after January 30th, 2026, updates and support for this
chart will be provided in the new repository"_. That date is eight months past, so
the chart in Grafana's repository is unmaintained — and `grafana-community/tempo`
3.0.0 carries Tempo **3.0.3** against 2.9.0.

`grafana/loki` is the sharper case, because **it is not deprecated at all — it is a
different product's chart.** Its README: _"As of March 16, 2026, the Grafana Loki
Helm chart for OSS users has moved to grafana-community/helm-charts (forked at chart
version 6.55.0) … The chart in this repository is now maintained for Grafana
Enterprise Logs (GEL) users only."_ Its one-line description says "Helm chart for
Grafana Enterprise Logs", which is easy to read straight past when `helm search`
prints it truncated. JEIGER is an OSS user, so it was the **wrong chart** rather
than an old one — and nothing about installing it would have failed. The community
fork carries Loki **3.7.7** against 3.6.12.

`grafana/alloy` has neither flag nor notice, so it is the maintained one and stays.

**The general point, which is the reason this is its own section.** "Install the
latest stable from the registry" cannot be satisfied by asking the registry for a
version number — `helm search repo` reported both charts as current, with newer
appVersions than the repository has anywhere. It took reading `helm show chart` for
the `deprecated` flag and `helm show readme` for the migration notice. ADR-043 found
the same shape in an archived ingress controller and ADR-044 in Bitnami's images;
this is the third instance in five prompts, so it is a habit rather than an incident.

**Two consequences of the move itself**, both found by re-templating rather than
assumed:

- Tempo 3 **removed mem ballast**, so `tempo.memBallastSizeMbs` is no longer a
  setting. It was in the values file, silently doing nothing — exactly the kind of
  line that "reads as a knob and is not" which ADR-045 called out about KEDA's
  polling interval.
- Tempo 3's chart cannot be told to drop the Jaeger receiver. Helm merges maps, so
  listing only `otlp` leaves it; and `jaeger: null` deletes the key and then breaks
  the chart, whose Service template dereferences
  `receivers.jaeger.protocols.thrift_compact` unconditionally. The four ports stay,
  reachable only from inside `observability`, and the values file records the two
  dead ends so nobody repeats them.

The community Loki chart accepted every value unchanged, being a fork of the one
this file was written against.

---

## 6. A unit test is what keeps a dashboard honest

**Decision.** Every metric name lives in
`apps/api/src/telemetry/metrics.constants.ts`, and
`apps/api/test/infra/observability.test.ts` asserts in **both directions** that the
dashboards, the alert rules and the code agree.

**Why this is not over-engineering.** A Grafana panel names a metric as _text_.
Nothing fails when the instrument behind it is renamed, or was never added: the panel
draws an empty graph, and an empty graph during an incident reads as _"the system is
quiet"_. That is the worst possible way for a dashboard to be wrong, because it is
confidently reassuring. A Prometheus alert on a metric that does not exist is worse:
it can never fire, and nothing anywhere says so.

Neither failure is visible in staging. Both look exactly like a healthy platform.

The same argument the repository already makes twice: `helm-chart.test.ts` compares
the chart's declared environment variables against `ENV_SCHEMAS` so that "a variable
added to a deployable's schema and forgotten here fails a unit test rather than a
pod", and `dockerfiles.test.ts` asserts the eight PDD §16 deployables exist.

**It earned its place immediately.** The OTel-to-Prometheus translation appends a
spelled-out unit before the histogram suffix, so the SLO's denominator is
`http_server_request_duration_seconds_count` and not
`http_server_request_duration_count`. The first version of the alert rules had it
right and the first version of the test's own external-metric list had it wrong —
and the test caught that, which is precisely the class of error it exists for.

The converse sweep matters as much: an instrument emitted and never plotted is either
dead code or a panel somebody forgot.

---

## 7. The SLO is built on the HTTP layer's histogram, not on JEIGER's own counter

**Decision.** `jeiger:api_error_ratio:rate*` is computed from
`http_server_request_duration_seconds_count`, which
`@opentelemetry/instrumentation-http` emits. `jeiger_http_server_requests_total` —
JEIGER's own counter, which carries the `module` label PDD §17 asks for — is
**not** the SLO's denominator.

**Why.** JEIGER's counter is recorded by a Nest interceptor, and a Nest interceptor
runs _after_ the guards. A 401 from `JwtAuthGuard`, a 429 from the throttler, a 403
from `RequiresGuard` and the terminal 404 in `bootstrap.ts` never reach it. For
"which module is busy" that is irrelevant. For "what fraction of responses were
5xx" it is the whole question, and only the HTTP-layer histogram sees every response
whatever produced it.

Health probes are excluded from both at the source, by `ignoreIncomingRequestHook`
in `otel.ts`. That matters more than it looks: probes are the majority of requests to
an idle service and never fail, so including them would divide the error ratio by a
large constant and make the objective unbreakable.

**Four alerts, two severities, and the thresholds derived rather than chosen.** PRD
§8 sets 99.9%, which is an error budget of 0.1%. Every threshold is
`<burn rate> × 0.001`, so the objective is the only number to change; each alert
pairs a long window with a short one so that a recovered incident stops paging; and
the ladder inhibits downward in Alertmanager, so one incident produces one page
rather than four.

---

## 8. Verifying redaction found a leak that reading the redaction list could not

The prompt asked for "pino → Loki with PII redaction **verified**". That word is the
whole of this section.

`apps/api/src/logging/redaction.ts` was written in P04 and is unit-tested directly:
a payload carrying every category of secret goes through a real pino configured
exactly as the app configures it, and the line is inspected. Twenty-odd field names
across five containers, no duplicates, every path well-formed. It passed.

`02-verify.sh --redaction` asks a different question. It sends a known value through
a **real api-core**, waits for Alloy to ship the line, and searches **Loki** for that
literal. The first time it ran properly it failed, and the log line says why:

```json
"url":   "/api/v1/search?q=redaction-probe&password=verify-secret-1789281940-23826",
"query": { "q": "redaction-probe", "password": "[redacted]" },
"headers": { "authorization": "[redacted]" }
```

Two of the three are right. `req.url` is **one string**, and no pino path expression
can reach half of a string — so the query string had been arriving in the aggregator
in clear, next to a parsed copy that read `[redacted]`. There is no way to tell that
line from a correctly redacted one without knowing what was sent.

The fix is `redactUrl`, driven by the same `SENSITIVE_KEYS` array the paths are
generated from, so the raw URL and the parsed query cannot come to disagree. It is
selective rather than dropping the query string, because `?q=` and `?cursor=` are
most of why a URL is worth logging; it compares the key **decoded**, so
`?p%61ssword=` does not slip past; and it is applied to `res.headers.location` as
well, because closing one half of a leak and leaving its twin open is how this one
survived five phases.

**What this changes about how the rest of the repository should be read.** Three
checks in this directory were written to test an assumption rather than assert it —
the local-path PVC premise (§4), the chart pins (§5a), and this. All three found
something. Two of the three findings were in code that had tests passing over the
defect. The general form is: **a unit test proves a configuration is what it says it
is; only the live path proves it does what it is for.** Where a security control has
both, both are worth having, and where it has only the first, that is a gap rather
than coverage.

---

## 9. The 5xx burst is two claims, because the API refuses to produce a 500

The acceptance criterion is "synthetic 5xx burst triggers the burn-rate alert in
staging". Driving it needs server errors, and **this API does not produce any**.
Twenty-one shapes were tried — unparseable JSON, an array where an object is wanted,
a null body, a cursor that is not base64, a twenty-digit `limit`, a malformed
percent-escape, an empty `Idempotency-Key`, a POST to a GET route, coordinates out of
range — and every one is answered 200, 400 or 404 by the global `ValidationPipe`, the
DTOs and the exception filter. A 4xx correctly does not burn an availability budget.

The two ways to manufacture a 500 were both refused, and for reasons this ADR should
record rather than leave as taste:

- **A deliberately-failing route in production code.** CLAUDE.md forbids inventing
  behaviour no document specifies, and a `/deep-failure-probe` endpoint shipped so
  that a verification script can pass is exactly that. It would also be reachable in
  production.
- **Breaking a data store so handlers throw.** Destructive against a running
  environment, and not something a verification script should do unattended.

So the criterion is split, and each half is proven where it can be:

| claim                                                                             | proven by                                                                                                      |
| --------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| api-core emits the SLO metric, with the right `service_name` and status attribute | §7 of `02-verify.sh`, against live traffic                                                                     |
| a 5xx in that metric fires the burn-rate alert and reaches Alertmanager           | `--burst` stage two: one OTLP point with `http.response.status_code=500` pushed through the **real** collector |

Stage two is not a shortcut past the interesting part. The injected point enters at
the collector, so the resource-attribute mapping, the scrape, the recording rule, the
burn-rate expression, the `for: 2m` and the Alertmanager route are all the real ones.
What is left inferred is only that api-core labels a 500 `5xx` in the same metric it
labels a 200 — the same instrumentation, one attribute value apart.

`OBS_BURST_ROUTE` exists so that an operator who _does_ have a failing route makes
stage one sufficient by itself, and `02-verify.sh` reports which stage it used.

---

## Consequences

**Good.**

- **A PII leak that had been live since P04 is closed.** A secret in a query string
  was reaching Loki in `req.url` while the parsed copy beside it read `[redacted]`
  (§8). Nothing but sending a known value through a real request and searching the
  aggregator for it would have found that.
- PDD §17's table is real: seven dashboards, four alert families, and the store
  exporters behind them. `02-verify.sh` walks the acceptance criteria as named
  checks against a live cluster.
- PDD §17's span attributes have a call site at last. `jeiger.user_hash` is set on
  every authenticated request by `RequestTelemetryInterceptor`, and P40 is the prompt
  that noticed the three helpers had none.
- `apps/api` gained four instruments, each needed by a panel or an alert PDD §17
  names, each with bounded labels, and each in one registry a test reads.
- The `can()` pipeline's failure mode is now visible.
  `JeigerEntitlementDenyingEverything` catches the case where every gated capability
  disappears while the API returns 200 and the SLO stays green — which nothing else
  in the platform would have reported.

**Accepted costs.**

- One more namespace, one more chart family to keep pinned, and a second JEIGER-built
  image.
- A second `privileged` namespace, `observability-node`, holding node-exporter and
  nothing else (§4). It was not in the first design and it is a real cost.
- No Ingress for Grafana, Prometheus or Alertmanager, so access needs a kubeconfig
  and a port-forward. Publishing Grafana needs an authentication decision no document
  makes; PRD §12 carries it.
- Loki and Tempo are on filesystem storage with no off-site copy — the sibling of
  PRD §12 q191 about the PostgreSQL backups.
- `apps/game` remains un-traced, because it remains a placeholder. Its chart already
  carries `OTEL_EXPORTER_OTLP_ENDPOINT`, so P59 adds one `--import` flag.

**Defects only a real install could find.** Six, and each is now a comment where it
happened rather than a memory:

1. **Grafana would not start at all.** The chart's `initChownData` adds a `busybox`
   initContainer running `chown -R` as root with CHOWN and DAC_OVERRIDE, and
   `restricted` rejects the whole pod. `helm` reported success, because a rejected
   pod is a ReplicaSet's problem rather than a release's — so every other component
   came up and Grafana had zero pods. `fsGroup` does the same job through the
   kubelet.
2. **`ADD` from a URL creates mode 0600, and its parent directory 0700.** The
   jmx-exporter image built perfectly and failed at pod start with
   `Unable to access jarfile`. Fixing the file mode alone left the directory
   unreadable.
3. **`jmx_prometheus_standalone` with no arguments blocks rather than printing
   usage.** A build-verification step written around that hangs for ever.
4. **`redis_exporter --redis.password-file` expects a JSON map** of address to
   password, not a password. A file containing the password is refused at boot with
   `invalid character 'l' looking for beginning of value`.
5. **Two of the five charts had moved repository**, one of them silently to a
   different product — §5a. Neither is a defect in this repository; both would have
   shipped an unmaintained or wrong artefact.
6. **`KUBECONFIG` in Unix form is unreadable to a Windows `kubectl`** once
   `MSYS2_ARG_CONV_EXCL='*'` is set — which `lib.sh` sets for a good reason — and the
   symptom is `error: namespace observability does not exist` on a cluster where it
   plainly does. `lib.sh` now normalises it and asserts the cluster is reachable, so
   the failure says what is wrong.

Also worth recording: the `*-data` LimitRange sets `min.memory: 64Mi` **per
container**, and the redis_exporter's natural footprint is under half that. A 32Mi
request is rejected at admission with a message about a limit range, and the
StatefulSet reports `FailedCreate` about something unrelated to Redis.

## References

- `infra/observability/README.md` — what the stack is
- `infra/observability/docs/OBSERVABILITY.md` — how to use and extend it
- `infra/observability/docs/ALERTS.md` — the runbook every `runbook_url` points at
- `infra/observability/evidence/acceptance.txt` — what was executed
- PDD §17; PRD §8 (Availability, Observability); PRD §12 q186, q205–209
