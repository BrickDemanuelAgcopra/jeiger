- [x] TASK-040 · 2026-09-13 · PDD §17 · PRD §8 Observability · ADR-047 · 34 new files + 38 amended, listed below · 69/69 named cluster checks, 4926 unit tests, 45 shell scripts shellcheck-clean; all three acceptance criteria met

  **Prompt:** P40 · TASK-040 — Prometheus, Grafana, Loki, Tempo, dashboards-as-code, alerts.

  **What this closed.** Three places in the repository already pointed at outputs that did not exist. `infra/helm/jeiger/values.yaml` had set `global.otlpEndpoint` to `otel-collector.observability.svc.cluster.local:4318` since P38 with the comment _"P40 · TASK-040 deploys it; until then exports fail and are logged by the SDK"_, and nothing was listening. `base/postgres/cluster.yaml` kept `enablePodMonitor: false` because the CRD did not exist. `scaledobject.yaml` chose KEDA over `prometheus-adapter` partly because _"an exporter publishing BullMQ depth does not exist at all"_. And `apps/api/src/telemetry/span-attributes.ts` had offered `setTraceEventId`, `setTraceGameId` and `setTraceUserHash` since P04 with **no call site anywhere** — so no trace had ever carried a user. The platform was fully instrumented and completely invisible.

  ### Four defects found by running it, none visible on paper
  1. **The entire API SLO selected zero series.** Every recording rule, all four burn-rate alerts, `JeigerApiNoTelemetry` and six panels filtered `service_name="api-core"`. `_helpers.tpl` has set `OTEL_SERVICE_NAME` to `jeiger-<name>` since P38. Everything upstream was healthy — rules loaded, expressions validated by the operator's webhook, dashboards rendered, 59 checks green — because an SLO over no series looks exactly like a healthy API nobody is calling. Fixed in 22 places, then made unrepeatable: `observability.test.ts` now reads the prefix out of `_helpers.tpl` and fails if any selector disagrees (mutation-tested).

  2. **A PII leak in the logs, live since P04.** `REDACT_PATHS` masks `req.query.password`; pino-http also logs `req.url`, and a URL is one string that no path expression can reach half of. So `?password=hunter2` had been reaching Loki in clear, beside a parsed copy reading `[redacted]`. `test/redaction.test.ts` had been passing throughout — it asks whether the configuration is what it claims, which is a different question from whether a secret is stored. Fixed with `redactUrl`, driven by the same `SENSITIVE_KEYS` so the two halves cannot diverge, applied to `res.headers.location` as well. ADR-047 §8, PRD §12 q210.

  3. **The disk alert had nothing to alert on.** P40 first shipped node-exporter disabled, on the argument that with `local-path` a PersistentVolume _is_ a node directory, so `kubelet_volume_stats_*` would do — which kept every namespace `restricted`. The premise was given a check rather than a paragraph, and the check found **no such series at all**: of thirteen pods the kubelet reports volume statistics for twelve and not one volume carries a `pvcRef`, because local-path provisions `hostPath` and that plugin implements no metrics provider. Reversed: node-exporter now runs in a `privileged` `observability-node` holding that one DaemonSet, and `02-verify.sh` asserts both that it is there and that nothing else is. ADR-047 §4, PRD §12 q206.

  4. **Two of the five charts had moved house and only the registry said so.** `grafana/tempo` is `deprecated: true` (migrated to grafana-community, Jan 2026) and `grafana/loki` 7.x is now the Grafana **Enterprise** Logs chart, the OSS one having forked to grafana-community at 6.55.0. Installing the pinned versions from the old repository would have installed different software. Both repointed; an `add_repo` helper now makes alias and URL impossible to drift. ADR-047 §5a.

  ### Cluster-side defects, all of the "installed, healthy, silently wrong" kind
  - **CoreDNS was a DOWN target because of a JEIGER NetworkPolicy** — `allow-dns` opened 53 and not 9153.
  - **The kubelet resource-metrics target was permanently 404.** kube-prometheus-stack still defaults `resourcePath` to `/metrics/resource/v1alpha1`, removed from the kubelet in Kubernetes 1.18. Confirmed against the live kubelet (200 on `/metrics/resource`, 404 on the versioned path) before changing it.
  - **node-exporter could not start** in k3s-in-Docker: the chart mounts `/` with `HostToContainer`, which the runtime refuses unless the host root is a shared or slave mount. `mountPropagation: None` is the chart's own documented alternative; what it costs is written next to the setting.
  - **`02-verify.sh` asserted a `/` filesystem** where the real claim is "some reported filesystem contains the directory local-path writes into" — which on this cluster is `/var/lib/rancher/k3s`. The narrow assertion failed a configuration that was correct.
  - **Two checks were vacuous and passed anyway.** `--redaction` reported "the API did not answer" and then passed, because an absent secret and an unreachable API look identical to it; it had also been probing `:3000` while the chart has said `3001` since P38. Both now discover the port from the Service and fail rather than note when the result would prove nothing.

  ### Three defects in the verification script itself

  Found by running it, and the third is the instructive one.

  - **The injected counter did not increase.** Stage two pushed the same `count` every time, and `rate()` of a constant is zero — so the SLI stayed `NaN` (0/0) and the alert correctly never fired.
  - **The poll window was too short.** Four things happen in series before that alert can fire: the collector exports, Prometheus scrapes twice so `rate()` has a slope, the SLI _recording_ rule evaluates, and only then does the alert begin its `for: 2m`. Six minutes caught it mid-ramp.
  - **The check could not see a firing alert.** It grepped `/api/v1/alerts` for `"alertname":"…"[^}]*` and looked for `firing` in the match. `"state"` lives _outside_ the `labels` object, so `[^}]*` stops at the end of the labels and the state is never in the slice — the expression could never match, whatever the alert was doing. It now queries the `ALERTS` series with `alertstate="firing"`. **A check that cannot observe success reports a failure for ever, and sends the reader off to audit five things that were all correct — worse than having no check.**

  ### The 5xx burst is two claims

  The API **does not produce a 500**. Twenty-one shapes were tried — unparseable JSON, an array where an object is wanted, a null body, a non-base64 cursor, a twenty-digit `limit`, a bad percent-escape, an empty `Idempotency-Key`, a POST to a GET route — and every one is answered 200, 400 or 404, which is correct and does not burn an availability budget. The two ways to manufacture one were refused: a deliberately-failing route is behaviour no document specifies (CLAUDE.md), and breaking a data store is destructive against a running environment. So the criterion is split — api-core emits the SLO metric (§7, live traffic); a 5xx in that metric fires the alert and reaches Alertmanager (`--burst` stage two, one OTLP point through the **real** collector, so the mapping, scrape, recording rule, expression, `for:` and route are all real). What stays inferred is that api-core labels a 500 `5xx` in the same metric it labels a 200. ADR-047 §9.

  **Files touched**

  - **New — `infra/observability/` (25):** `README.md`, `versions.env`, `lib.sh`, `01-install.sh`, `02-verify.sh`, `03-dashboards.sh`; `values/{kube-prometheus-stack,kube-prometheus-stack.staging,kube-prometheus-stack.prod,tempo,loki,alloy,otel-collector}.values.yaml`; `config/{alloy.alloy,alertmanager.yaml.tmpl}`; `manifests/{00-scrape-collector.yaml.tmpl,10-scrape-stores.yaml.tmpl,90-verify-probe.yaml.tmpl}`; `alerts/{api-slo,queues,commerce,datastores}.rules.yaml`; `dashboards/jeiger-{api,queues,game,event-funnel,commerce,data-stores,notifications}.json`; `docs/{OBSERVABILITY.md,ALERTS.md}`; `evidence/acceptance.txt`.
  - **New — `apps/api` (13):** `src/telemetry/{metrics.constants,http-metrics,request-telemetry.interceptor,telemetry.module}.ts`; `src/infra/queue/{queue-metrics,queue-metrics.module}.ts`; `src/modules/entitlement/can/entitlement-metrics.ts`; `src/modules/commerce/webhooks/commerce-metrics.ts`; `test/telemetry/{metrics.constants,request-telemetry}.test.ts`; `test/infra/{observability,queue-metrics}.test.ts`; `test/support/fake-meter.ts`; `test/modules/{commerce/commerce-metrics,entitlement/entitlement-metrics}.test.ts`.
  - **New elsewhere (4):** `docs/adr/ADR-047-observability-stack.md`; `infra/k8s/data/images/{jmx-exporter.Dockerfile,build-jmx-exporter.sh}`; `infra/k8s/data/base/cassandra/jmx-exporter-config.yaml`; `infra/k8s/data/base/opensearch-exporter/deployment.yaml`.
  - **Amended — `apps/api`:** `src/logging/{redaction,logging.module}.ts` (defect 2), `test/redaction.test.ts` (+7 cases), `src/{app,api-worker,notification-worker,indexer}.module.ts`, `src/modules/entitlement/{entitlement.module.ts,can/entitlement-resolver.service.ts}`, `src/modules/commerce/{commerce.module.ts,webhooks/webhook-dispatcher.service.ts}`, `src/modules/notification/notification-metrics.ts`, `test/modules/notification/support/fakes.ts`, `test/integration/queue.integration.test.ts`.
  - **Amended — infra:** `infra/helm/jeiger/templates/deployment.yaml` + both snapshots; `infra/k8s/bootstrap/{manifests/00-namespaces.yaml,manifests/10-quotas.yaml,manifests/20-network-policies.yaml,06-verify.sh,lib/common.sh}`; `infra/k8s/data/{versions.env,lib.sh,dev-secrets.sh,03-verify.sh,base/kustomization.yaml,base/cassandra/statefulset.yaml,base/redis/statefulset.yaml,base/postgres/cluster.yaml,values/opensearch.values.yaml}`; `infra/release/local/values-local.yaml`; `.github/workflows/ci.yml` (a repo-wide `shellcheck` step, 45 scripts).
  - **Amended — docs:** `docs/JEIGER_PDD.md` §17, `docs/JEIGER_PRD.md` (q186 answered; q205–q210 added), `docs/adr/README.md`, `Pending_Tasks.md`.

  **Verification**

  ```
  $ pnpm lint                Tasks: 10 successful, 10 total · 0 warnings, 0 errors
  $ pnpm typecheck           Tasks: 13 successful, 13 total
  $ pnpm test                Test Files 263 passed (263) · Tests 4925 passed | 1 skipped
  $ pnpm format:check        All matched files use Prettier code style!
  $ shellcheck (45 scripts)  exit 0
  $ infra/helm/jeiger/verify.sh
                             snapshot matches (3195 / 3229 lines) · OK
  $ pnpm test:integration    Test Files 29 passed (29) · Tests 615 passed | 6 skipped
  $ infra/observability/02-verify.sh staging --all
                             13 sections, PASS 69   FAIL 0
  ```

  All three acceptance criteria, from that run:

  ```
  1. dashboards render with live staging data
       PASS  API: requests per module: 4 series (jeiger_http_server_requests_total)
       PASS  API: the SLO denominator: 8 series (http_server_request_duration_seconds_count)
       PASS  Data stores: free space per filesystem: 9 series
  2. synthetic 5xx burst triggers the burn-rate alert
       PASS  JeigerApiErrorBudgetBurnFast is FIRING
       PASS  Alertmanager received it (group_wait is 30s, so this is the real path)
  3. trace search by eventId works
       PASS  Tempo answers a TraceQL search on .jeiger.event_id
  ```

  Full transcript, including the log line that exposed the redaction leak, in `infra/observability/evidence/acceptance.txt`.

  **Known and accepted**

  - **The cluster is k3s-in-Docker, not a Contabo VPS.** Two settings exist because of that and are documented where they are set: node-exporter's `mountPropagation: None`, and the disk check accepting `/var/lib/rancher/k3s` in place of `/`. On a systemd host neither would be needed.
  - **The store exporters were not verified on this cluster.** `01-install.sh --skip-stores` was used throughout: `infra/k8s/data` and the observability stack do not fit in 16 GiB of Docker together. Each exporter image was run against its compose container instead (`infra/k8s/data/03-verify.sh`), which proves the metric names the Data stores dashboard uses exist, and does not prove the ServiceMonitors select them.
  - **No application call site for `jeiger.event_id` or `jeiger.game_id`.** There are no `events` rows until P43 and no games until P58/P59. `jeiger.user_hash` does have one as of this task. PRD §12 q208.
  - **Game and Event funnel dashboards are placeholders**, and each placeholder panel names the prompt that fills it (P59, P47) and the instrument to add — because an instrument invented ahead of the code it measures decides that code's shape.
  - **Grafana, Prometheus and Alertmanager have no Ingress.** Publishing Grafana needs an authentication decision no document in this repository makes. Access is `kubectl port-forward`. PRD §12 q205.
  - **Loki and Tempo store on local filesystem volumes with no off-site copy** — the sibling of q191. PRD §12 q207.
  - **The OpenSearch latency alert is on a mean, not the p95** PRD §8 sets its objective against, because `elasticsearch_exporter` publishes only a cumulative total and a count. PRD §12 q209.
  - **`pnpm test:integration` cannot run while anything else uses Docker, and the reason is measurable.** `test/setup/containers.ts` starts Cassandra with no heap cap, so it sizes itself from the VM total: `-Xms7922M -Xmx7922M` plus `-XX:MaxDirectMemorySize=3961M` — **8.59 GiB of a 15.47 GiB Docker VM**, measured with `docker stats`. With k3s (1.92 GiB) also up, OpenSearch cannot start and the run dies with `URL / not accessible after 120000ms`. That is what took Docker Desktop's engine down twice during this task. Stopping k3s frees enough and the suite passes in 490s. **The fix is a heap cap in `test/setup/containers.ts`, which is P05's file and outside this task** — recorded here rather than changed, because a test-infrastructure edit is not P40's to make. Until then: run integration tests alone.
  - Carried over and still true: the React Native / Expo upgrade group is deferred (P34's, as P38 and P39 also recorded); the CI `e2e` and `helm` jobs have never executed; local Node is v22.20.0 against the pinned 24.20.0.
