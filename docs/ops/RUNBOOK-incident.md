# Incident runbook — v1

P41 · TASK-041b. It is 3am, something is firing, and you have been awake for
ninety seconds.

This is the **procedure**.
[`infra/observability/docs/ALERTS.md`](../../infra/observability/docs/ALERTS.md)
is the **reference** — one section per alert, what its expression means, what
tuning it has, and every `runbook_url` in
`infra/observability/alerts/` points there. Nothing below duplicates it; the
scenarios are the classes of thing that go wrong and what to do about them,
linking to the per-alert section for the detail.

**Version 1 caveat, stated first because it changes what you can trust:** no
JEIGER incident has ever happened. Every procedure here is derived from the
system's design and from the failures P36–P41 actually hit while building it —
not from an outage. Correct it the first time it is wrong, which is the only way
a runbook ever becomes true.

---

## 0. The first ninety seconds

```sh
export KUBECONFIG=…                       # the environment that is on fire
kubectl -n <env> get pods                 # what is not Running
kubectl -n <env> get events --sort-by=.lastTimestamp | tail -30
helm history jeiger -n <env>              # did something change?
```

`helm history` is third on purpose. **The most likely cause of an incident is
the most recent release**, and if the top row is minutes old you are probably
looking at a rollback rather than a diagnosis.

### Is it worth rolling back?

Roll back if the release is recent **and** you do not already know the cause.
Diagnosing on a healthy previous revision is strictly better than diagnosing on
a broken current one, and the release is still there to look at.

```sh
helm rollback jeiger -n <env>
infra/release/smoke.sh --environment <env> --tag <the tag you went back to>
```

Do **not** roll back without reading the pre-flight rule first: `helm rollback`
runs **no migration**. If the release you are undoing added one, going back puts
old code in front of a new schema. When that is the situation, fix forward.

---

## 1. Declare, and say so somewhere

An incident nobody has declared is one person guessing while everybody else
assumes it is handled. Say the four things, in one message, before you start:

> **what is broken** · **who is affected** · **what you are doing** · **when you
> will next update**

Then keep the last one. A five-minute silence during an incident is read as
"still broken and getting worse", whether or not it is.

---

## 2. Scenarios

### The API is returning errors — `JeigerApiErrorBudgetBurn*`

Four alerts, one condition, four speeds. **Fast** is minutes of budget an hour;
**VerySlow** is a slow bleed you have days to fix. Treat Fast as a page and the
other three as work.

```sh
kubectl -n <env> logs deploy/api-core --tail=100 | grep -i error
kubectl -n <env> get pods -l app.kubernetes.io/name=api-core
# Grafana → JEIGER / API → "Failing modules (5xx per second)"
```

The dashboard panel is the one that saves time: it breaks the rate down **by
module**, so "commerce is throwing and nothing else is" is one glance rather
than a log trawl.

Most likely, in order: the release you just shipped; a data store that is up but
refusing (see below — the API deliberately boots without one and reports it at
`/health/ready`, so the pods look fine); a dependency's outage surfacing as a
5xx JEIGER should be turning into a 503.

→ [ALERTS.md](../../infra/observability/docs/ALERTS.md#jeigerapierrorbudgetburnfast)

### Nothing is being reported at all — `JeigerApiNoTelemetry`, `JeigerLogShippingStopped`, `Jeiger*MetricsAbsent`

**This is not "the alert is broken".** It is the alert that fires when the thing
that would tell you is gone, and it has two very different causes:

- **The API is not serving.** Check that first — `kubectl get pods`. An absent
  metric and a dead service look identical from Prometheus.
- **The telemetry path is broken** and the platform is fine: the collector, the
  ServiceMonitor's selector, or a NetworkPolicy. P40 found CoreDNS down as a
  target because `allow-dns` opened 53 and not 9153.

```sh
kubectl -n observability logs deploy/otel-collector --tail=50
kubectl -n observability port-forward svc/…-prometheus 9090   # → /targets
```

Until you know which, **assume the platform is down**. The other way round is
how an outage lasts an extra hour.

### A queue is backing up — `JeigerQueueBacklogAge`, `JeigerQueueDeadLetterNotEmpty`

```sh
kubectl -n <env> get pods -l app.kubernetes.io/name=api-worker
kubectl -n <env> logs deploy/api-worker --tail=100
# Grafana → JEIGER / Queues → depth and age by queue
```

**Age, not depth, is the signal.** A deep queue that is draining is a busy
platform; a shallow one whose oldest job is an hour old is a worker that is not
working. The commonest cause is a worker that booted, could not reach Redis, and
stayed `Running` — CLAUDE.md's "boot never depends on a store being reachable"
is right for the API and means a worker can look healthy and drain nothing.

A non-empty dead-letter queue is **never** transient. Something failed its
retries; read one job before you requeue any.

→ [ALERTS.md](../../infra/observability/docs/ALERTS.md#jeigerqueuebacklogage)

### A data store is unhappy — `JeigerRedisDown`, `JeigerOpenSearchClusterRed`, `JeigerPostgresReplicationLag`, `JeigerCassandraCompactionBacklog`

```sh
kubectl -n <env>-data get pods
kubectl -n <env>-data logs <the pod> --tail=100
kubectl -n <env> exec deploy/api-core -- wget -qO- localhost:3001/api/v1/health/ready
```

That third command is the one to run early: `/health/ready` names **which** of
the four stores is down, from the application's point of view, which is not
always the same as the store's own. A store that is up and refusing the
application's credentials reports as healthy to itself.

**Redis down is wider than it looks.** Sessions, OTPs, quotas, rate limits, the
entitlement cache, the masonry seed and BullMQ all live there. Two behaviours
are deliberate and worth knowing before you panic: session revocation **fails
open** on an unreachable Redis, bounded by the access-token TTL; and the OTP
per-phone and per-IP limits **fail closed**, so phone registration stops.

**OpenSearch red means search is degraded, not that the platform is down.**
Resist restarting it: a red cluster recovering is a red cluster you are
interrupting.

→ [ALERTS.md](../../infra/observability/docs/ALERTS.md#jeigerredisdown)

### A volume is filling — `JeigerVolumeAlmostFull`, `JeigerVolumeFillingUp`

`FillingUp` predicts; `AlmostFull` states. The first is the one you want, because
the second arrives with no room to manoeuvre.

```sh
kubectl -n <env>-data exec <pod> -- df -h
```

On this cluster storage is `local-path`, which means a PersistentVolume is a
directory on the node and **the node's disk is the ceiling for all of them at
once**. Cassandra's compaction and Loki's chunks are the usual culprits.

→ [ALERTS.md](../../infra/observability/docs/ALERTS.md#jeigervolumealmostfull)

### Payments are failing — `JeigerWebhookHandlerFailing`, `JeigerPaymentIntentFailureRateHigh`, `JeigerWebhookIgnoredSpike`

Money is the one place where "wait and see" is wrong, because every minute is
transactions that either did not happen or happened and were not recorded.

```sh
kubectl -n <env> logs deploy/api-core --tail=200 | grep -i webhook
# …and Stripe's own dashboard, which is the other half of the truth
```

**`WebhookIgnoredSpike` is the subtle one.** Webhooks are being received and
discarded — usually a signature mismatch after a secret rotation, or an event
type JEIGER does not handle. Neither shows up as an error rate; both mean
JEIGER's view of the world is drifting from Stripe's.

Webhook handling is idempotent by design, so replaying from Stripe once the
cause is fixed is safe.

→ [ALERTS.md](../../infra/observability/docs/ALERTS.md#jeigerwebhookhandlerfailing)

### Everything is being denied — `JeigerEntitlementDenyingEverything`

The `can()` pipeline refusing nearly every request. Usually a **configuration**
failure rather than a code one, and the deny **reason** tells you which step:

| reason        | look at                                                          |
| ------------- | ---------------------------------------------------------------- |
| `flag`        | a flag was turned off, or left `disabled` at a percentage         |
| `geo`         | an `eligibility_rules` row — a `deny` wins over every `allow`     |
| `mode`        | a mode hook that cannot answer; every hook that cannot, denies    |
| `entitlement` | the `entitlements` matrix — empty grants nothing, by design       |
| `plan`        | as above, or a subscription that lapsed                           |
| `role`        | `Principal.roles`, read per request and failing **closed**        |
| `quota`       | a reset that did not run                                          |

Grafana → JEIGER / API → **Denials by reason** splits it in one panel. Every one
of those steps fails closed on purpose, so "denying everything" is what a broken
dependency of the pipeline looks like — not necessarily a broken rule.

→ [ALERTS.md](../../infra/observability/docs/ALERTS.md#jeigerentitlementdenyingeverything)

### Nobody is receiving notifications — `JeigerNotificationDeliveryFailing`

```sh
kubectl -n <env> logs deploy/notification-worker --tail=100
NOTIFY_PROBE_EMAIL=you@… pnpm --filter api notify:probe
```

The probe is the fast answer: it sends one message through the real pipeline and
reports the `notification_log` outcome, which distinguishes a provider that is
refusing from a worker that is not running — and those look the same from the
outside.

**Every refusal is a row.** `suppressed`, `throttled`, `capped`, `opted_out`,
`no_template`, `no_address`, `out_of_audience` are the seven ways a message is
deliberately not sent, and they are not failures. A spike in one of them is a
configuration change, not an outage.

→ [ALERTS.md](../../infra/observability/docs/ALERTS.md#jeigernotificationdeliveryfailing)

---

## 3. Mitigations that are not a rollback

Reach for these when the cause is understood and the fix is not a deploy.

**Turn the feature off.** The fastest mitigation JEIGER has, and what flags are
for:

```sh
infra/release/flag-rollout.sh --environment <env> --flag <key> --to 0
```

`0` is exactly off for everyone — not approximately — and takes effect within
the flag cache TTL.

**Change a product rule.** `rps.cycle_minutes`, `event.invite_expiry_hours`, a
throttle bucket: `PUT /admin/config/:key`. Every write is an `admin_audit` row,
so the change is recoverable and attributable.

**Scale.** `kubectl -n <env> scale deploy/<name> --replicas=N`. Watch the
namespace quota — a `FailedCreate: exceeded quota` event is the backstop
working, not a bug.

**Restart.** `kubectl -n <env> rollout restart deploy/<name>`. It fixes a wedged
process and hides the evidence of why it wedged, so take the logs first.

---

## 4. Afterwards

Within a day, while it is still clear:

1. **A timeline.** First symptom, first alert, first human, mitigation, resolution.
   The gap between "first symptom" and "first alert" is the most valuable number
   in the document, because it is the one you can shorten.
2. **What the monitoring missed.** If a human noticed before an alert did, that is
   the finding. A new alert belongs in `infra/observability/alerts/` with a
   section in `ALERTS.md`, or it does not exist.
3. **Fix this file.** Every command above that turned out to be wrong, every
   scenario that was not here. A runbook written once and never corrected is
   worse than none, because it is trusted.
4. **Open the follow-ups**, and record anything the design documents did not
   answer under PRD §12. "We did not know" is a gap in the documents, not in the
   person.

No blame. The system let it happen; people are how it was caught.
