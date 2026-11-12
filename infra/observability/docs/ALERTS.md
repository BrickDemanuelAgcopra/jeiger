# Alert runbook

Every alert's `runbook_url` points at a section here, and Alertmanager puts that
link in the notification body — so this file is what somebody reads at 3am. Each
section says **what fired**, **what it means**, and **the first thing to do**, in
that order and nothing else. Background belongs in the PDD.

P40 · TASK-040 · PDD §17 · ADR-047.

---

## Setting up notifications

Alertmanager routes by `severity`: **`page`** goes to email _and_ Telegram,
**`ticket`** to Telegram only, delivered silently (no sound or buzz). Nothing else
routes — a rule with any other severity reaches the catch-all, which pages.

`01-install.sh` renders `config/alertmanager.yaml.tmpl` into a Secret. **Without the
seven variables below it installs a DEGRADED config whose every route goes
nowhere**, says so loudly, and `02-verify.sh` fails the notification check until
they are supplied. That is deliberate: a monitoring stack that silently notifies
nobody is worse than one that says it is not configured.

```sh
export ALERT_EMAIL_TO='oncall@example.com'
export ALERT_EMAIL_FROM='alerts@jeiger.com'
export ALERT_SMTP_SMARTHOST='smtp.example.com:587'
export ALERT_SMTP_USERNAME='alerts@jeiger.com'
export ALERT_SMTP_PASSWORD='…'            # a credential
export ALERT_TELEGRAM_CHAT_ID='-1234567890'    # the group's ID; negative
export ALERT_TELEGRAM_BOT_TOKEN='…'             # a credential

infra/observability/01-install.sh staging
infra/observability/02-verify.sh staging      # asserts both receivers exist
```

The two credentials become the Secret `alertmanager-credentials`, read by
Alertmanager as **files** (`smtp_auth_password_file`, `telegram_bot_token_file`)
rather than as config values. **A Telegram bot token is a credential**: anyone holding
it can post as the bot to every chat it is in.

**The Telegram side** (PRD §12 q1223), done once in the Telegram app:

1. **@BotFather** → `/newbot` → a name and a username ending in `bot`. Its reply
   holds the token; it goes straight into a file on `jeiger-1` (below), never chat.
2. A **private group** with the people who should be paged, plus the bot. Send
   `/start@<bot_username>` in it: a bot in a group sees only commands addressed to
   it, and `getUpdates` has nothing to show until it has seen one.
3. The group's **chat ID**, read back by the bot itself, the token staying out of
   `argv`:

   ```sh
   umask 077
   read -rs t; printf '%s' "$t" > ~/am-tg; unset t     # paste the token, Enter
   u="https://api.telegram.org/bot$(cat ~/am-tg)/getUpdates"
   printf 'url = "%s"\n' "$u" | curl -s -K - | grep -oE '"chat":\{"id":-?[0-9]+,"(title|first_name)":"[^"]*"' | sort -u
   unset u
   ```

   The **negative** ID beside the group's title is `ALERT_TELEGRAM_CHAT_ID`; a
   positive one is somebody's private chat with the bot. Keep the group private
   and without topics: Telegram upgrades it to a supergroup otherwise, and its ID
   changes to `-100…`.

**The email side:** a Gmail account with 2-Step Verification and an app password
(https://myaccount.google.com/apppasswords). `ALERT_EMAIL_FROM` must be that same
account, or Gmail rewrites the sender.

**On a real cluster, nothing comes from your shell** (TASK-108z, the `v0.6.0` gate):

- **The routing is committed** as `config/alerting.<env>.env`: the five non-secret
  `ALERT_*` lines, one `KEY='value'` each. `01-install.sh` reads it for any variable
  not already in the environment, and refuses the file if it names either credential.
- **The credentials are sealed** as
  `infra/k8s/secrets/observability/alertmanager-credentials.sealedsecret.yaml` (strict
  scope). The owner seals it as `brick` on `jeiger-1`, where `seal.sh` reaches the
  controller, from two files that are deleted afterwards. The values never appear on a
  command line, in this repository or in chat:

  ```sh
  umask 077
  read -rs v; printf '%s' "$v" > ~/am-smtp; unset v   # paste the Gmail app password, Enter
  # ~/am-tg already holds the bot token, from the getUpdates step above
  sudo ./infra/k8s/bootstrap/seal.sh observability alertmanager-credentials \
    --from-file=smtp-password="$HOME/am-smtp" --from-file=telegram-bot-token="$HOME/am-tg"
  shred -u ~/am-smtp ~/am-tg
  ```

  A sealed-manifest PR carries the file. After it merges, `01-install.sh prod` applies
  it: it annotates the plain Secret an earlier install created with
  `sealedsecrets.bitnami.com/managed=true` so that the controller may overwrite it, and
  waits until the SealedSecret owns the Secret and both files are non-empty. A
  degraded install never overwrites a sealed Secret.

- **A third, optional key: `watchdog-url`** (TASK-235, ADR-178 §4). It is the AWS
  relay's function URL followed by its `WatchdogPath` (stack `jeiger-alert-relay`,
  `infra/aws/jeiger-alert-relay.yaml`, output `FunctionUrl`), and it turns the
  `Watchdog` route into a heartbeat that CloudWatch watches from outside the host. A
  SealedSecret is sealed whole, so adding it means sealing all three again, on the
  host's controller:

  ```sh
  umask 077
  read -rs v; printf '%s' "$v" > ~/am-smtp; unset v   # the Gmail app password
  read -rs v; printf '%s' "$v" > ~/am-tg; unset v     # the bot token
  read -rs v; printf '%s' "$v" > ~/am-wd; unset v     # https://<id>.lambda-url.us-east-2.on.aws/<WatchdogPath>
  sudo ./infra/k8s/bootstrap/seal.sh observability alertmanager-credentials \
    --from-file=smtp-password="$HOME/am-smtp" --from-file=telegram-bot-token="$HOME/am-tg" \
    --from-file=watchdog-url="$HOME/am-wd"
  shred -u ~/am-smtp ~/am-tg ~/am-wd
  ```

  Without the key, `01-install.sh` routes `Watchdog` to `jeiger-null` and says so; a
  webhook with no URL file would fail every minute and page. With it, turn the stack's
  `WatchdogAlarmActions` to `true` once `02-verify.sh prod` is green.

- **Credentials in the environment still win**, so a local or rehearsal install works
  as before (`ALERT_WATCHDOG_URL` is the optional third).

**Proving it reaches a human:** `02-verify.sh prod` must pass the notification check.
Then send one `severity=page` test alert to Alertmanager's v2 API. A page goes to email
**and** Telegram; a ticket goes to Telegram only, silently. Check that it arrives on
both. With `amtool alert add`, pass both `--start` and `--end`: with `--end` alone the
alert's start equals its end, and the email's "Started" line shows the end time.

### Silencing

```sh
kubectl -n observability port-forward svc/kube-prometheus-stack-alertmanager 9093:9093
# http://localhost:9093 -> Silences -> New
```

Silence the narrowest matcher that covers it, and always set an end time. A silence
with no expiry is how an alert stops existing.

### The chart's own alerts

kube-prometheus-stack's rules (`KubePodCrashLooping`, `KubeHpaMaxedOut`, …) link to
`runbooks.prometheus-operator.dev`, not here. 44 of their rendered descriptions end
"on cluster ." because `cluster` is an external label, added after the text is
rendered. `KubeHpaMaxedOut`'s is replaced in
`values/kube-prometheus-stack.values.yaml`; the rest are accepted as they are (prod
operator R11, TASK-108z).

---

## The API SLO

Four alerts, one objective: PRD §8's **99.9% availability**, which is an error
budget of 0.1% — 43 minutes of total failure per thirty days.

They differ only in how fast the budget is being spent. Each pairs a long window
with a short one so that a recovered incident stops paging, and each threshold is
`<burn rate> × 0.001` so the objective is the only number to change.

### JeigerApiErrorBudgetBurnFast

**What fired.** More than 14.4× the sustainable 5xx rate, over the last hour _and_
the last five minutes. At this rate the month's budget is gone in two days.

**What it means.** An outage. Not a regression — something is broken now.

**First thing.** JEIGER / API dashboard → _failing modules_. That names the PDD §4
module, and the logs panel below is already filtered to its errors. Then:

- Did something just deploy? `helm history jeiger -n <env>`. If the timing matches,
  `infra/release/deploy.sh` has a rollback and `docs/RELEASE.md` is the procedure.
- Is a store unreachable? `/health/ready` on api-core reports per-store, and JEIGER
  / Data stores says which.
- Is it one route or all of them? One route is a bug; all of them is a dependency.

### JeigerApiErrorBudgetBurnMedium

**What fired.** 6× over six hours and thirty minutes. The budget is gone in five
days.

**What it means.** A fraction of requests has been failing for hours. Nobody has
reported it, which usually means it affects one plan tier, one region or one
endpoint.

**First thing.** The same per-module panel, but widen the time range to a day and
look for the step change — then match it against `helm history`. This is almost
always a release.

### JeigerApiErrorBudgetBurnSlow · JeigerApiErrorBudgetBurnVerySlow

**What fired.** 3× over a day, or 1× over three days.

**What it means.** `ticket`, not a page. `Slow` is "a deploy three days ago broke
one endpoint for one plan tier and nobody noticed". `VerySlow` is worse in one
specific way: the objective is being _met_ with no margin, so the next real incident
breaks it.

**First thing.** Nothing tonight. Put it in the backlog with the module name from
the dashboard.

### JeigerApiNoTelemetry

**What fired.** No `http_server_request_duration_seconds_count` for api-core for
thirty minutes.

**What it means.** Either nothing is calling the API, or **the telemetry path is
broken** — and the four alerts above are inert until it resolves. Prometheus cannot
distinguish the two, which is why this alert exists at all.

**First thing.** Decide which it is:

```sh
# Is the collector up, and is Prometheus scraping it?
kubectl -n observability get pods -l app.kubernetes.io/name=opentelemetry-collector
# Prometheus -> Status -> Targets -> otel-collector-bridge

# Is api-core exporting? A pod that cannot reach the collector says so and carries on.
kubectl -n <env> logs deploy/api-core | grep -i otlp
```

If the collector is healthy and the target is up, it is genuinely idle — expected in
staging overnight.

---

## Queues

### JeigerQueueBacklogAge

**What fired.** The oldest _eligible_ job on a queue has been waiting more than five
minutes (PDD §17's threshold), in the environment the alert names
(`k8s_namespace_name`; one alert per environment and queue since TASK-108z, R7). A
staging backlog routes to the ticket and never pages.

**What it means.** Something that should have happened has not: a settlement, a
notification, an erasure with a legal deadline. Note that **age excludes intended
delay** — a `billing` queue full of dunning retries due on Thursday reads zero — so
this is real waiting.

**First thing.** The queue name is in the notification. Then:

```sh
kubectl -n <env> get deploy api-worker notification-worker indexer
kubectl -n <env> get scaledobject          # KEDA: is it scaling on depth?
kubectl -n <env> logs deploy/<the worker that drains it> --tail=100
```

`queue.constants.ts` says which worker drains which queue. A queue climbing while
replicas stay flat is a ScaledObject problem, not a worker problem.

### JeigerQueueDeadLetterNotEmpty

**What fired.** A job exhausted every retry, in the environment the alert names
(`k8s_namespace_name`; one alert per environment and queue since TASK-108z, so the
count is that environment's own).

**What it means.** Evidence. Nothing retries it and nothing evicts it — that is the
design (`queue.constants.ts`: "it has to survive until someone has looked at it").
The alert stays up until a human acts, deliberately.

**First thing.** Read the jobs, fix the cause, then re-enqueue _deliberately_:

```sh
# The payload carries the original data, the error and the attempt count.
kubectl -n <env> exec deploy/api-worker -- node -e '…'   # or the ops console
```

Never bulk re-enqueue without reading one first. A dead letter usually means the
job would fail again.

### JeigerGameTimerJobsFailing

**What fired.** `game-forfeit` has failed jobs, or work older than two minutes.

**What it means.** RPS matches are not resolving. PDD §9.2 makes this queue the
authoritative half of the game — "a BullMQ delayed job resolves forfeits with no
client connected; the room is a view, not truth" — so a stuck queue means matches
hang, **and a hanging match blocks the Date Event it decides**. PRD §8 says game
degradation must never block event confirmation.

**First thing.** The two-minute threshold is tighter than the platform's five for
that reason. Check `api-worker`, and note that `rps.outage_grace_minutes` is the
fallback of last resort (the match resolves `FIFTY_FIFTY`) — fix the worker before
it elapses, because that fallback is visible to users.

### JeigerQueueExporterAbsent

**What fired.** No `jeiger_queue_waiting` from the environment the alert names for
fifteen minutes (`k8s_namespace_name`; one `absent()` per environment since
TASK-108z, R7, so staging's series can no longer hide a prod api-worker that is
gone). Prod pages; staging routes to the ticket.

**What it means.** `api-worker` is the only deployable that reports queue depth
(`queue-metrics.module.ts`), so either it is down — in which case no background work
is happening at all — or its OTLP export has stopped. Every queue alert is inert
until this resolves.

**First thing.** `kubectl -n <env> get deploy api-worker`. If it is running, the
problem is the export path, and `JeigerApiNoTelemetry`'s steps apply.

---

## Notifications

### JeigerNotificationDeliveryFailing

**What fired.** More than a fifth of deliveries through one provider on one channel
have not reached `sent` for fifteen minutes.

**What it means.** The notification engine records failures rather than throwing
(`NOT-1`), so **nothing else will report this** — there are no errors, only a
falling ratio.

**First thing.** The provider and channel are in the notification. Every refusal is
a `notification_log` row with a reason, so start there rather than with the
provider's status page: `suppressed` and an opted-out preference are the engine
working correctly, while a credential failure is not. To fail over, edit the
`notification.email_provider_order` config row — it is a config change, not a
deploy.

### JeigerLogShippingStopped

**What fired.** Alloy has pushed nothing to Loki for fifteen minutes.

**What it means.** Grafana's log panels are empty for reasons that have nothing to
do with the platform — and an empty log panel reads as a quiet system.

**First thing.** Alloy reads through the Kubernetes API rather than a hostPath
(ADR-047 §3), so the usual causes are RBAC and the API server:

```sh
kubectl -n observability logs deploy/alloy --tail=50
kubectl auth can-i get pods/log --as=system:serviceaccount:observability:alloy
```

---

## Commerce

### JeigerWebhookHandlerFailing

**What fired.** A provider webhook handler has been throwing for ten minutes.

**What it means.** Revenue events are being lost, and **nothing else will report
it**. `WebhookDispatcherService` answers 200 to Stripe whatever happens once the
signature verifies — deliberately, because a non-2xx triggers a three-day retry
schedule that cannot fix a broken handler. So Stripe is satisfied, the API's error
rate is untouched, and renewals, disputes and payouts are piling up as `failed`
rows.

**First thing.** The table has the errors:

```sql
SELECT type, error, created_at FROM webhook_events
WHERE status = 'failed' ORDER BY created_at DESC LIMIT 20;
```

Fix the handler, then replay from Stripe's dashboard — the claim is idempotent, so a
replay of an event that later succeeded is a no-op.

### JeigerPaymentIntentFailureRateHigh

**What fired.** More than half of PaymentIntents failed over thirty minutes, at a
volume high enough for the ratio to mean something.

**What it means.** Not ordinary payment failure — expired cards and abandoned 3-D
Secure are a few percent and healthy. Half is a misconfiguration.

**First thing.** Stripe dashboard → Radar, for a rule rejecting everything, and →
account status, for a restriction. Then the `fee_schedule` and the price book for a
zero-amount or wrong-currency charge.

### JeigerWebhookIgnoredSpike

**What fired.** More webhooks were ignored than processed over an hour.

**What it means.** `ticket`. Either the Stripe endpoint is subscribed to events this
build does not handle — harmless, worth trimming — or to a family that _should_ be
handled and is not, in which case renewals are being discarded silently.

**First thing.** The `event_type` label on
`jeiger_commerce_webhooks_total{outcome="ignored"}` names the families. Compare
against `HANDLED_STRIPE_EVENT_PREFIXES`.

---

## Entitlement

### JeigerEntitlementDenyingEverything

**What fired.** More than nine in ten `can()` decisions are denials that are not
`plan`.

**What it means.** The PDD §6 pipeline is failing closed. `EntitlementResolver`
denies on any error — deliberately, because "a capability that becomes reachable
because a store was briefly unreachable is a security failure" — so an unreachable
Redis, a flag store that is not answering or an eligibility registry throwing all
look like this. **The API returns 200 throughout**, so no error-rate alert fires and
the SLO stays green while nobody can do anything.

`plan` is excluded because a high `plan` denial rate is the upgrade funnel working.

**First thing.** JEIGER / API → _denials by reason_. The `reason` label names the
step, and each maps to one dependency: `flag` → Redis and `feature_flags`; `geo` →
`eligibility_rules` and the geo registry; `mode` → `profiles`; `plan` → the matrix
cache; `role` → `user_roles`; `quota` → Redis.

---

## Data stores

### JeigerPostgresReplicationLag

**What fired.** Streaming lag above thirty seconds for five minutes.

**What it means.** A failover now loses that much committed data — events, payments,
RPS results. ADR-044 bounds the recovery _point_ at five minutes through
`archive_timeout`; this is the other half of that promise.

**First thing.**

```sh
kubectl -n <env>-data get cluster pg-jeiger          # CNPG's own view
kubectl cnpg status pg-jeiger -n <env>-data          # if the plugin is installed
```

Check the replica's CPU and disk, and whether WAL archiving is keeping up — a
stalled archiver holds WAL on the primary and eventually fills it, which is a worse
failure than the lag.

### JeigerPostgresMetricsAbsent · JeigerCassandraMetricsAbsent

**What fired.** The metric an alert above depends on has been absent for thirty
minutes.

**What it means.** That alert is inert. These two families are the ones whose names
JEIGER could not verify against a live upstream — CloudNativePG's, and Cassandra's
because JEIGER's own JMX rules define them — so a rename would silently disable the
alert. This is the guard.

**First thing.** Find the real names and fix the rule:

```sh
# PostgreSQL
kubectl get --raw /api/v1/namespaces/<env>-data/pods/pg-jeiger-1:9187/proxy/metrics | grep replication
# Cassandra — `jmx_scrape_error 1` means the sidecar reached the pod and failed to read JMX
kubectl get --raw /api/v1/namespaces/<env>-data/pods/cassandra-0:9404/proxy/metrics | grep -E 'jmx_scrape|^cassandra_'
```

### JeigerVolumeAlmostFull

**What fired.** Less than 15% of a node filesystem is free.

**What it means.** On `local-path` storage every PersistentVolume is a directory on
that filesystem, so this is the headroom PostgreSQL, Cassandra, OpenSearch,
Prometheus and Loki are _all_ sharing. **15% rather than 5% because Cassandra needs
free space to compact** — a disk that fills cannot compact its way out.

**First thing.** `allowVolumeExpansion` is false on the `jeiger-data` StorageClass
(local-path cannot honour it), so the fix is deleting data or moving a StatefulSet,
not resizing. Usual culprits, in order: Loki's retention
(`limits_config.retention_period`, and check the compactor is actually enforcing
it), Prometheus's retention, a Cassandra keyspace with no TTL.

```sh
kubectl -n observability-node exec ds/kube-prometheus-stack-prometheus-node-exporter -- df -h
```

### JeigerVolumeFillingUp

**What fired.** At the last six hours' rate, the filesystem runs out within four
days.

**What it means.** `ticket`, and the more useful of the two — four days' warning
beats deleting data under pressure at 2am.

**First thing.** Decide whether the growth is expected. If it is, plan the capacity
now.

### JeigerDiskMetricsAbsent

**What fired.** No `node_filesystem_avail_bytes` for thirty minutes.

**What it means.** The two alerts above are inert. This guard exists because PDD
§17's disk alert has already been built on a metric that did not exist:
`kubelet_volume_stats_*`, which `local-path` never produces (ADR-047 §4). Having
been wrong once, the metric gets a watchdog.

**First thing.**

```sh
kubectl -n observability-node get ds,pods
# It needs hostPID, hostNetwork and a hostPath mount, so the namespace must be privileged:
kubectl get ns observability-node -o jsonpath='{.metadata.labels}' ; echo
# And its ServiceMonitor needs the selector label:
kubectl -n observability-node get servicemonitor -o jsonpath='{.items[*].metadata.labels}' ; echo
```

Prometheus also needs egress to `:9100` on the node addresses —
`allow-egress-apiserver` in `20-network-policies.yaml`, which is where that port is
allowed. node-exporter runs `hostNetwork`, so it is reached by an address rule
rather than a namespace one.

### JeigerRedisDown

**What fired.** The exporter cannot reach a Redis node.

**What it means.** Redis holds sessions, OTP challenges, quota counters, rate-limit
buckets, the masonry seed, the entitlement cache and every BullMQ job. Its absence
is **mostly invisible in the API's error rate**, because so much of the platform
fails closed rather than failing: `can()` denies, the throttler refuses. The SLO
would stay green while nobody could do anything.

**First thing.** If it is the Sentinel master, HAProxy should already be presenting
a promoted replica (ADR-044 §6) — confirm that it is, because `apps/api` reads a
single `REDIS_URL` and has no Sentinel awareness of its own:

```sh
kubectl -n <env>-data get pods -l app.kubernetes.io/name=redis
kubectl -n <env>-data exec redis-0 -c sentinel -- redis-cli -p 26379 sentinel master jeiger
```

### JeigerRedisMemoryHigh

**What fired.** Redis is above 85% of `maxmemory`.

**What it means.** What happens next depends on `maxmemory-policy`. With an eviction
policy, **sessions and quota counters start disappearing with no error anywhere** —
users are logged out and allowances reset. With `noeviction`, writes fail and BullMQ
cannot enqueue.

**First thing.** `redis_evicted_keys_total` on the Data stores dashboard says which
it is. Then look for a key prefix growing without a TTL — every prefix in
`apps/api` is versioned and documented where it is defined.

### JeigerOpenSearchClusterRed

**What fired.** A primary shard is unassigned.

**What it means.** Part of an index is unreadable, so **search returns partial
results without saying so**: a business that cannot be found, an event that does not
appear. (`yellow` is normal during a rolling restart and is not alerted on.)

**First thing.**

```sh
kubectl -n <env>-data exec opensearch-cluster-master-0 -- \
  curl -sk -u admin:$PW 'https://localhost:9200/_cluster/allocation/explain?pretty'
```

PostgreSQL is the source of truth, so a reindex rebuilds:
`pnpm --filter api search:reindex`.

### JeigerOpenSearchQueryLatencyHigh

**What fired.** Mean query time above 250ms for fifteen minutes.

**What it means.** PRD §8's objective is a **p95** under 500ms. This is a _mean_ —
the exporter publishes a cumulative total and a count, so a mean is the only latency
derivable — and 250ms mean is roughly where a p95 of 500ms sits. Treat it as a proxy.

**First thing.** JVM heap (`elasticsearch_jvm_memory_used_bytes`), thread-pool
rejections, and whether a shard has moved to a node that is also compacting
Cassandra.

### JeigerCassandraCompactionBacklog

**What fired.** More than a hundred pending compactions for half an hour.

**What it means.** This gets worse on its own: more SSTables → slower reads and more
disk → and compaction needs the disk it does not have. PDD §20 names Cassandra
operations as a risk for exactly this.

**First thing.** Check the volume's headroom first — `JeigerVolumeAlmostFull` is the
other end of the same problem — then:

```sh
kubectl -n <env>-data exec cassandra-0 -- nodetool compactionstats
kubectl -n <env>-data exec cassandra-0 -- nodetool tablestats <keyspace>
```

---

## Nodes, etcd and Sentinel

TASK-108z: etcd slow requests, leader changes and Sentinel TILT on all three nodes in
the same minutes. `alerts/node-stalls.rules.yaml` holds the node and etcd rules and
`loki-rules/sentinel.rules.yaml` the Sentinel ones (LogQL, evaluated by Loki's ruler).
The etcd series exist only once `infra/k8s/bootstrap/08-etcd-metrics.sh` has run on
every server and the prod sizing's kubeEtcd scrape is installed.

**The first question for every alert here is whether the other two nodes show it in
the same minute.** All three at once with no write burst of ours is the provider (a
Contabo ticket, PDD §16); one node, driven by one of our processes, is ours to fix.

### JeigerNodeCpuSteal

**What fired.** The hypervisor took more than 5 % of a node's CPU time for two
minutes.

**What it means.** The node's processes ran late without being busy. etcd misses its
heartbeat and apply budgets, and a Sentinel whose timer jumps by two seconds enters
TILT.

**First thing.** Compare the three nodes on the same panel
(`rate(node_cpu_seconds_total{mode="steal"}[2m])`). All three together goes to the
provider with the timestamps; one node is that node's host.

### JeigerNodeIowait

**What fired.** A node's CPUs spent more than 10 % of two minutes idle with I/O
outstanding.

**What it means.** The disk is holding the CPU up. etcd fsyncs its WAL on every
write, so this precedes JeigerEtcdSlowApplies.

**First thing.** Find the writer: `sudo pidstat -d 1 10` on the node, or the
TASK-108z capture (`iostat -x 1` shows whether it is throughput or latency).

### JeigerNodeIoPressure

**What fired.** For more than 10 % of two minutes every runnable task on a node was
stalled on I/O at once (PSI `io full`).

**What it means.** Worse than iowait: nothing on the node made progress. etcd,
PostgreSQL and Cassandra on that node all waited together.

**First thing.** As for JeigerNodeIowait. If the node's disk is the slow one
(jeiger-2's synced writes measured about seven times slower in TASK-096c), say so in
the ticket.

### JeigerNodeCpuPressure

**What fired.** Some task on a node was runnable and not running for more than 40 %
of two minutes (PSI `cpu some`).

**Why 40 %.** The first draft said 20 %, on the theory that sixteen mostly idle cores
keep this near zero. The TASK-108z capture disproved it: jeiger-1 sat at 7–23 s of
every minute (12–38 %) with no steal and no stall, so 20 % would have fired from the
first scrape and been ignored from then on (prod operator, #65 review). 40 % is above
the worst minute seen. It is a starting point: once node-exporter has a day of data,
set it from the per-node p99 of `rate(node_pressure_cpu_waiting_seconds_total[2m])`
and record the numbers here.

**What it means.** Above that baseline, with low CPU usage, this is steal or a CPU
limit, not load.

**First thing.** Check JeigerNodeCpuSteal for the same node, then container
throttling (`container_cpu_cfs_throttled_periods_total`) for the pods on it.

### JeigerEtcdSlowApplies

**What fired.** etcd on a node took longer than its 100 ms budget to apply more than
ten requests in five minutes.

**What it means.** `etcd_server_slow_apply_total` is incremented where etcd logs
`apply request took too long`, so this is the k3s journal count TASK-108z made by
hand. The API server waits on every one, and so does every controller.

**First thing.** The same minute on JeigerNodeIowait, JeigerNodeIoPressure and
JeigerNodeCpuSteal for that node. Slow applies with none of them is etcd itself
(database size, compaction): `journalctl -u k3s` on the node.

### JeigerEtcdLeaderChanges

**What fired.** An etcd member saw the leader change at least twice in fifteen
minutes.

**What it means.** An election starts when a follower stops hearing the leader's
heartbeat in time. A stalled leader node causes that as surely as a network fault,
and writes pause for each election.

**First thing.** Which node was leader before each change
(`etcd_server_is_leader`), and whether that node stalled in the same minute.

### JeigerEtcdNoLeader

**What fired.** An etcd member has had no leader for a minute.

**What it means.** If two of three members report it, quorum is lost and the API
server refuses every write: no deploy, no rollback, no scaling, no controller
progress. Running pods keep running.

**First thing.** `kubectl get nodes` and `sudo ./08-etcd-metrics.sh --verify` on each
server. Do not restart a second server while one is down; that is how two of three
become none.

### JeigerSentinelTilt

**What fired.** A Sentinel logged `+tilt`.

**What it means.** Sentinel enters TILT when its own timer jumps by more than two
seconds, meaning the process was not scheduled or the clock moved. For 30 s it
neither votes nor fails over.

**First thing.** The node the pod runs on (`kubectl -n <env>-data get pod <pod> -o
wide`), then that node's steal and PSI in the same minute.

### JeigerSentinelQuorumLost

**What fired.** Two or more Sentinels in one environment tilted within two minutes.

**What it means.** Failover needs two votes. While two of three are tilted, a lost
Redis master is not replaced: HAProxy marks it down and has no writable backend to
offer until a vote succeeds.

**First thing.** As for JeigerSentinelTilt, for both pods. Two nodes stalling in the
same second is the strongest single sign of a provider-level cause.

### JeigerSentinelSdownFlapping

**What fired.** A Sentinel marked a peer subjectively down more than four times in
fifteen minutes.

**What it means.** Against a Sentinel, the peer is usually tilting or stalling. Against
a redis-server it is a real outage, and JeigerRedisDown should be firing too.

**First thing.** Read the lines:

```logql
{namespace="<env>-data", container="sentinel", pod="<pod>"} |= "sdown"
```

The third field says whether the peer was a `sentinel`, a `slave` or the `master`.

## The two alerts that must never be silenced

**`Watchdog`** always fires, by design. It is a dead-man's switch: its _absence_ is
what says monitoring has stopped. It routes to a null receiver today; wiring it to
an external dead-man's-switch service is P109's. `02-verify.sh` asserts it is
present, because a Watchdog that stopped firing is the one failure this stack cannot
report about itself.

**`JeigerApiNoTelemetry`** is what makes the SLO alerts trustworthy. Silencing it
means silencing the thing that would tell you the other four cannot fire.
