# Using and extending JEIGER's observability

P40 · TASK-040 · PDD §17 · ADR-047. The README is what the stack _is_; this is how
to use it and how to add to it without breaking the parts that catch mistakes.

---

## Getting in

There is no Ingress, by design (ADR-047 §6). Access is a kubeconfig.

```sh
export KUBECONFIG=...

# Grafana — the one you want almost always
kubectl -n observability port-forward svc/kube-prometheus-stack-grafana 3000:80
kubectl -n observability get secret grafana-admin \
  -o jsonpath='{.data.admin-password}' | base64 -d    # user: admin

# Prometheus — for a query the dashboards do not answer
kubectl -n observability port-forward svc/kube-prometheus-stack-prometheus 9090:9090

# Alertmanager — to silence something, or to see what is firing
kubectl -n observability port-forward svc/kube-prometheus-stack-alertmanager 9093:9093
```

---

## The three questions this stack exists to answer

### "Is the API healthy?" → **JEIGER / API**

Start at the two stat panels. Availability is PRD §8's 99.9% over thirty days;
the error budget beside it is what is left of the 0.1%. If both are green, the
platform has been fine and whatever prompted the question is either very recent or
not an availability problem.

If the burn rate is above 1, work down: _responses by status class_ says whether it
is 4xx or 5xx, _failing modules_ names the PDD §4 module, and the logs panel at the
bottom is filtered to that module's errors. Each log line carries `trace_id` as
structured metadata and Grafana turns it into a link to the trace in Tempo.

**A 4xx band with no 5xx is usually not a bug.** Check the _denials by reason_
panel: a spike in `flag` after a deploy is a rollout that went backwards, `plan` is
the upgrade funnel, and everything-but-`plan` rising together is the `can()`
pipeline failing closed because a store is unreachable — which returns 200 to every
caller, so no error-rate panel would show it. `JeigerEntitlementDenyingEverything`
pages on exactly that.

### "Did that thing happen?" → **JEIGER / Queues** and **JEIGER / Notifications**

Almost everything JEIGER does for a user after a request returns is a BullMQ job: a
settlement, an invitation, a reminder, an erasure with a legal deadline. The Queues
dashboard's first panel is _oldest eligible job_, and the 5-minute line on it is
PDD §17's alert threshold.

**Depth is not the question; age is.** `billing` is normally full of dunning
retries due on Thursday and `product-stats` is debounced, so a deep queue is
routine. A queue whose oldest _eligible_ job is minutes old is a worker that is not
draining.

_Dead-lettered jobs_ should be zero for ever. A non-zero value is a settlement that
never happened or a notification nobody received, and nothing retries it.

For "why did this user not get the email", the dashboard narrows it — _refusals by
outcome_ distinguishes suppressed from throttled from opted-out — and then
`notification_log` has the row for that recipient. Two of those outcomes are the
engine working correctly, not failures.

### "Is a store in trouble?" → **JEIGER / Data stores**

The top panel is volume headroom, and it is first deliberately: on `local-path`
storage a PersistentVolume is a directory on the node, so this is the number that
takes the other four down. A Cassandra volume that fills **cannot compact its way
out**, because compaction needs free space — which is why the alert fires at 15%
free rather than 5%.

---

## Tracing one event across the platform

PDD §17: _"Traces propagate `eventId`, `gameId`, `userId` (hashed) as span
attributes for end-to-end debugging of invitation → game → settlement."_

In Grafana → Explore → Tempo → TraceQL:

```
{ .jeiger.event_id = "01J..." }     # every span about one event, any process
{ .jeiger.game_id  = "01J..." }     # one RPS match
{ .jeiger.user_hash = "a1b2c3..." } # one account's requests
```

`user_hash` is SHA-256 truncated to 128 bits, so it is reproducible from a user id
without the trace backend ever holding one:

```sh
node -e 'console.log(require("crypto").createHash("sha256").update(process.argv[1]).digest("hex").slice(0,32))' <user-id>
```

### What works today, and what does not

| Attribute          | Call site                                                  | Status              |
| ------------------ | ---------------------------------------------------------- | ------------------- |
| `jeiger.user_hash` | `RequestTelemetryInterceptor`, every authenticated request | **live**            |
| `jeiger.event_id`  | none yet                                                   | searchable, no data |
| `jeiger.game_id`   | none yet                                                   | searchable, no data |

The pipeline is proven for all three — `02-verify.sh --trace` pushes a span carrying
`jeiger.event_id` through the real collector and searches it back out of Tempo — but
two of them have no application call site, because the rows do not exist yet.
`events` arrive in **P43**, games in **P58/P59**.

**If you are the prompt that creates an `events` row:** call
`setTraceEventId(event.id)` from the service that handles it, and
`setTraceGameId(game.id)` likewise. They are in
`apps/api/src/telemetry/span-attributes.ts`, they take a branded type for the user
hash so a raw id cannot be passed, and they are no-ops when nothing is recording —
so no injected dependency and no guard is needed at the call site.

---

## Adding a metric

Four steps, and the first is the one that makes the rest safe.

**1. Declare it in `apps/api/src/telemetry/metrics.constants.ts`.**

```ts
eventTransitions: {
  name: 'jeiger.event.transitions',
  kind: 'counter',
  unit: '',
  attributes: ['from', 'to'],
},
```

`unit` is `''` for a count; `'s'`, `'ms'` and `'By'` are spelled out and appended
by the exporter, so `prometheusName()` computes what Prometheus will actually hold.
Getting that wrong by hand is how a panel ends up drawing nothing — it happened
while P40 was written, and the test below caught it.

**2. Create the instrument from the declaration**, never from a literal:

```ts
meter.createCounter(METRICS.eventTransitions.name, { description: '…' });
```

**3. Bound every attribute.** Each value must come from a closed set — an enum, a
config catalogue, a state machine's states. A user id or an error message as an
attribute is one time series per user. `webhookEventLabel()` in
`modules/commerce/webhooks/commerce-metrics.ts` is the pattern for bounding
something a third party controls.

**4. Put it on a panel.** `test/infra/observability.test.ts` fails if an instrument
is emitted and never plotted, and fails if a panel names a metric nothing emits. It
is the same test in both directions on purpose: a metric nobody looks at is dead
code, and a panel with no metric is worse than no panel.

### What a state machine wants

A counter per **transition**, not a gauge per state. A gauge ("how many events are
in `Sent`") cannot answer "what fraction of sent events reach confirmed", because
it does not know where a row came from. One counter with `from` and `to` gives the
funnel, the retry count and the expiry rate.

P47 applied this as a counter per funnel **step** (`jeiger.event.funnel{step,
event_type}`) rather than per raw `from → to` pair: PDD §17 names steps, a
participant's transition and an event's are different subjects, and the step list
(`EVENT_FUNNEL_STEPS` in `@jeiger/contracts`) is closed. The full transition history
is still one query away in `event_state_transitions`.

---

## Editing a dashboard

The files in `dashboards/` are the definition. `allowUiUpdates: false`, so a change
made in the browser is overwritten on the next sync.

```sh
# Edit in Grafana until it is right, then:
#   Dashboard settings -> JSON Model -> copy
# Paste into dashboards/jeiger-<name>.json, then:
./03-dashboards.sh --check      # validates: uid, title, null id, parseable
./03-dashboards.sh              # sync
```

Three things the check enforces, each because it has bitten somebody:

- **a stable `uid`** — without one, every sync creates a duplicate instead of
  updating the existing dashboard;
- **`"id": null`** — an exported dashboard carries the numeric id of the instance
  it came from, which means something different here;
- **a `description` on every panel** — during an incident, the person reading a
  graph is not the person who wrote it.

Adding a dashboard file means adding it to `REQUIRED_DASHBOARDS` in
`test/infra/observability.test.ts`, which asserts the set is a decision rather than
an accretion.

---

## Adding an alert

Put it in the `alerts/*.yaml` file whose subject matches, and give it all of:

```yaml
- alert: JeigerSomethingSpecific
  expr: …
  for: 5m # never omit: one bad scrape during a rollout
  labels:
    severity: page # or `ticket` — nothing else routes
    service: api-core
  annotations:
    summary: '…' # one line, with a label interpolated
    description: >- # what it means and what to do first
      …
    runbook_url: https://github.com/BrickDemanuelAgcopra/jeiger/blob/main/infra/observability/docs/ALERTS.md#jeigersomethingspecific
```

`severity` decides who hears about it: `page` goes to email **and** Telegram,
`ticket` to Telegram only, silently. Anything else falls through to the catch-all, which pages — so the
test asserts the value is one of the two.

The `runbook_url` is put in the notification body, so an empty one is a page with
nowhere to go. Add the matching section to `docs/ALERTS.md`; the test checks the
URL's shape, and a reviewer checks that the anchor exists.

**Then ask whether an `absent()` sibling is needed.** If the alert's metric comes
from somewhere JEIGER does not control — an upstream exporter, an operator — a
rename makes the alert inert with no error anywhere. `JeigerPostgresMetricsAbsent`
and `JeigerCassandraMetricsAbsent` are that pattern.

---

## When a dashboard is empty

In this order, because each step rules out the ones below it.

1. **Is it _supposed_ to be empty?** Game is empty until a match is played in the
   selected range — and its room panels stay empty while no `colyseus` pod exports
   metrics, even when its authoritative panels (cycles, reminders) are not.
   Event funnel is empty until an event is sent in the selected range.
2. **Is the series there at all?** Prometheus → the metric name. If it is missing,
   the problem is upstream of Grafana.
3. **Is the bridge being scraped?** Prometheus → Status → Targets →
   `otel-collector-bridge`. Everything `apps/api` emits arrives through that one
   scrape; if it is down, everything JEIGER-specific is empty at once.
4. **Is the app exporting?** `kubectl logs` on the pod, looking for OTLP export
   errors. A pod that cannot reach the collector logs it and carries on — that is
   deliberate (telemetry never takes the platform down) and it means the failure is
   quiet.
5. **Did the NetworkPolicy change?** `allow-egress-to-observability` in the app
   namespace and `allow-otlp-from-apps` in `observability` are both needed: a policy
   on the sender does not grant ingress on the receiver.
6. **Is it the label?** The commonest real cause. `k8s_namespace_name` is the
   environment; `deployment_environment_name` is `NODE_ENV` and reads `production`
   in staging too. A panel filtered on the wrong one is empty on a working cluster.

`./02-verify.sh staging --all` walks most of this automatically and says which step
failed.

Two of the six are there because they happened. Step 6 is how the **SLO** was empty
on a working cluster: every rule and six panels selected `service_name="api-core"`,
and the chart has set `OTEL_SERVICE_NAME` to `jeiger-<name>` since P38, so the entire
objective matched zero series — which looks exactly like a healthy API nobody is
calling. `apps/api/test/infra/observability.test.ts` now reads the value out of
`_helpers.tpl` and fails if the two disagree.

## Logs: what is redacted, and how that is checked

`apps/api/src/logging/redaction.ts` is the control, and it is checked in two places
that answer different questions.

- `apps/api/test/redaction.test.ts` — offline, and it asks **is the configuration
  what it claims**: every path well-formed, no duplicates, each category of secret
  masked by a real pino configured as the app configures it.
- `./02-verify.sh staging --redaction` — live, and it asks **does a known secret
  reach Loki**. It sends one through a real api-core, waits for Alloy, and searches
  for the literal.

**The second found a leak the first could not, and that is the point of having
both.** `REDACT_PATHS` masks `req.query.password`. pino-http also logs `req.url`,
which is one string — `/api/v1/search?q=x&password=hunter2` — and no path expression
reaches half of a string. So the query string had been arriving in clear beside a
parsed copy reading `[redacted]`, indistinguishable from correct redaction unless you
know what was sent. `redactUrl` closes it, driven by the same `SENSITIVE_KEYS` so the
two halves cannot diverge, and applied to `res.headers.location` as well. ADR-047 §8
and PRD §12 q210.

**Adding a field name** means adding it to `SENSITIVE_KEYS` and nowhere else: the
paths, the URL redaction and the test that sweeps `req.query.*` all read that array.
Then run `--redaction` against a cluster, not only the unit test.
