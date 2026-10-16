# `infra/observability` — Prometheus, Grafana, Loki, Tempo

P40 · TASK-040 · **PDD §17** · **PRD §8 Observability** · **ADR-047**

```sh
export KUBECONFIG=...                                   # a cluster with the namespaces
infra/k8s/bootstrap/03-apply-cluster-config.sh           # …which this creates
infra/k8s/bootstrap/04-install-addons.sh                 # …and this installs helm

./01-install.sh staging          # the stack, sized for staging
./02-verify.sh staging --all     # does it work?
./03-dashboards.sh               # re-sync dashboards after editing one
```

## What this answers

Before P40 the platform was fully instrumented and completely invisible.
`infra/helm/jeiger/values.yaml` had pointed every deployable at
`otel-collector.observability.svc.cluster.local:4318` since P38 — with a comment
saying "P40 · TASK-040 deploys it; until then exports fail and are logged by the
SDK" — and nothing was listening. `apps/api/src/telemetry/span-attributes.ts` had
offered `setTraceEventId` and `setTraceUserHash` since P04 and **nothing called
them**, so no trace had ever carried a user.

PDD §17 is a table of seven dashboards and four alert families. This directory is
that table, plus the three things it takes to make it true: somewhere for the
telemetry to go, something that scrapes each store, and a test that fails when a
panel and an instrument stop agreeing.

## The five components, and what each is for

|                             | What                                                            | Why this one                                                      |
| --------------------------- | --------------------------------------------------------------- | ----------------------------------------------------------------- |
| **kube-prometheus-stack**   | Prometheus, Alertmanager, Grafana, kube-state-metrics           | One chart, one operator, CRDs that everything else targets        |
| **OpenTelemetry collector** | OTLP in; traces → Tempo, metrics → a Prometheus scrape endpoint | The bridge. `apps/api` speaks OTLP and Prometheus scrapes         |
| **Tempo**                   | traces                                                          | `{ .jeiger.event_id = "…" }` across five processes and three days |
| **Loki**                    | logs                                                            | pino's JSON, searchable, with a link from each line to its trace  |
| **Alloy**                   | container logs → Loki                                           | Reads through the Kubernetes API, so it needs no hostPath         |

Plus four store exporters, which live **beside their store in `<env>-data`** —
see `infra/k8s/data`. That is forced, not chosen: an exporter needs the store's
password and a Secret cannot be read across namespaces.

And **node-exporter**, alone in `observability-node`, which is the one part of this
that needs a `privileged` namespace. Decision 3 below explains why it is here at
all — it was not, at first.

## The shape of a metric's journey

```
apps/api                     @opentelemetry/api meter
  │                          (telemetry/metrics.constants.ts — the registry)
  │  OTLP/HTTP :4318
  ▼
otel-collector               resource_constant_labels: an allow-list of five
  │                          attributes become Prometheus labels
  │  :8889/metrics
  ▼
Prometheus                   manifests/00-scrape-collector.yaml.tmpl
  │                          (drops pod/container — they name the COLLECTOR)
  ▼
Grafana                      dashboards/*.json, as ConfigMaps
```

Each hop has a way to fail invisibly, and each has something that catches it:

| Failure                                         | What catches it                                               |
| ----------------------------------------------- | ------------------------------------------------------------- |
| a panel names a metric the code does not emit   | `apps/api/test/infra/observability.test.ts` (offline)         |
| the collector is unreachable                    | `JeigerApiNoTelemetry`, and `02-verify.sh` section 3          |
| the ServiceMonitor did not match                | `02-verify.sh` — "the bridge is a live target"                |
| a store exporter cannot authenticate            | `infra/k8s/data/03-verify.sh` section 12                      |
| an alert's metric was renamed, or never existed | the three `absent()` alerts in `alerts/datastores.rules.yaml` |
| log collection stopped                          | `JeigerLogShippingStopped`                                    |

## Files

```
versions.env          every pin, and where each came from
lib.sh                sourced; adds render() to ../k8s/bootstrap/lib/common.sh
01-install.sh         the five charts + rules + dashboards + store scrapes
02-verify.sh          the acceptance criteria, as named checks
03-dashboards.sh      dashboards/*.json -> ConfigMaps the Grafana sidecar reads
values/               one file per chart; every line is a correction to a default
config/alloy.alloy    the log pipeline. A file, not a Helm value — see its header
config/alertmanager.yaml.tmpl   routing. No credential; see docs/ALERTS.md
manifests/            the ServiceMonitors, PodMonitors and the verify probe
alerts/               five PrometheusRule files (node-stalls: TASK-108z's node and etcd rules)
loki-rules/           LogQL alerts as ConfigMaps for Loki's ruler (Sentinel TILT and +sdown)
dashboards/           seven dashboards, one per PDD §17 row
docs/OBSERVABILITY.md how to use it, and how to add to it
docs/ALERTS.md        the runbook every alert's runbook_url points at
evidence/             what was executed, and what it proved
```

## Six decisions worth knowing before editing anything

**1. One namespace, both environments.** `observability` is not paired per
environment. Every metric and span carries `k8s.namespace.name`, so one Prometheus
separates `prod` from `staging` with a label and a query can compare them — which
is the point of the component. This answers PRD §12 q186. `01-install.sh` takes an
environment argument to choose a _sizing_ file and to render the per-environment
store scrapes; `--scrapes-only` is how a cluster running both gets both sets.

**2. `deployment_environment_name` is not the environment.** `otel.ts` sets it from
`NODE_ENV`, so it reads `production` in staging too. **`k8s_namespace_name` is the
environment label**, and every dashboard variable and every SLO rule uses it.

**3. node-exporter lives in its own `privileged` namespace, and that was a
reversal.** P40 first shipped without it, on the argument that a `local-path`
PersistentVolume _is_ a directory on the node — so `kubelet_volume_stats_*` would
report the filesystem that fills up and no privileged pod would be needed
anywhere. `02-verify.sh --disk` was written to test that claim rather than assert
it, and it is **false**: local-path provisions `hostPath` volumes, whose kubelet
plugin implements no metrics provider, so not one volume carries a `pvcRef` and
there are no PVC statistics on this cluster at all. PDD §17's disk alert had
nothing to alert on.

So node-exporter is back, in `observability-node` — the only namespace besides
`nginx-ingress` that is not `restricted`. `observability` itself stays
`restricted`, so the exemption buys one DaemonSet rather than a stack, and
`02-verify.sh` asserts both that node-exporter is there and that nothing else is.
The alert is on `node_filesystem_avail_bytes`. ADR-047 §4 has the whole story.

**4. No Ingress for Grafana, Prometheus or Alertmanager.** Publishing Grafana needs
an authentication decision no document in this repository makes, and CLAUDE.md
forbids inventing one (PRD §12). Until then access is `kubectl port-forward`, which
means access is a kubeconfig. Prometheus is a stronger case: its `/api/v1` answers
every query about the platform to anyone who can reach it, and it has no
authentication at all.

**5. Dashboards are files.** `allowUiUpdates: false`, so a change made in the
browser is overwritten on the next sync. Keeping one means exporting the JSON and
committing it — `docs/OBSERVABILITY.md` has the workflow.

**6. `02-verify.sh` is allowed to be wrong, and its checks are written on that
assumption.** Three of them test a premise rather than assert it, and all three
found something:

| check         | the premise                                                                    | what it found                                                                                                   |
| ------------- | ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| `--disk`      | a local-path PV _is_ a node directory, so `kubelet_volume_stats_*` is the disk | there are no such series **at all** (decision 3)                                                                |
| `--pins`      | the chart at this version in this repository is the software we think          | two of five had moved house — `grafana/tempo` is deprecated, `grafana/loki` 7.x is now the **Enterprise** chart |
| `--redaction` | `REDACT_PATHS` is configured, so secrets do not reach the aggregator           | `req.url` carried the query string in clear (ADR-047 §8)                                                        |

Two of those three had passing unit tests over the defect, which is the whole point:
**a unit test proves a configuration is what it says it is; only the live path proves
it does what it is for.** When adding a check here, prefer the form that can fail.

## What is deliberately empty

One dashboard still ships as a placeholder, and its placeholder panel names the
prompt that fills it:

- **Game** — `apps/game/src/main.ts` is an idling placeholder until P59. The one
  live panel is the `game-forfeit` queue, which is the authoritative half of the
  game (PDD §9.2: "the room is a view, not truth").

**Event funnel** was the second placeholder until P47, which records every step of
PDD §8's machines as `jeiger.event.funnel{step, event_type}` (`EventFunnelRecorder`)
and replaced the text panel with the funnel, PRD §9's two negotiation ratios, the
counter-proposal rounds and the `costshare` queue. Its panels are empty on a cluster
where no event has been sent, which is not the same as broken — `02-verify.sh`
counts the series.

The Commerce dashboard is half-empty for the same reason: settlement lag and payout
status are P77's. Each placeholder says what instrument to add and where its name
goes, because an instrument invented ahead of the code it measures decides that
code's shape.
