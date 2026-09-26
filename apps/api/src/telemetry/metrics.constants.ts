/**
 * Every metric `apps/api` emits, in one place (PDD §17, P40 · TASK-040).
 *
 * ## Why a registry rather than a string beside each `createCounter`
 *
 * A Grafana panel and a Prometheus rule name a metric as *text*. Nothing in a
 * dashboard JSON fails when the instrument behind it is renamed, or was never
 * added — the panel simply draws an empty graph, and an empty graph during an
 * incident reads as "the system is quiet". So the names live here, the
 * instruments are created from here, and `test/infra/observability.test.ts`
 * asserts that every `jeiger_*` series a dashboard or an alert rule references
 * is one of these. A panel that outlives its metric fails a unit test.
 *
 * ## The OTel name is not the Prometheus name
 *
 * `apps/api` speaks OpenTelemetry; Grafana reads Prometheus. The collector's
 * `prometheus` exporter translates between them
 * (`infra/observability/values/otel-collector.values.yaml`) and the translation
 * is lossy enough to get wrong by hand:
 *
 *   · `.` becomes `_`
 *   · a monotonic counter gains `_total`
 *   · a non-empty unit is spelled out and appended — `s` → `_seconds`,
 *     `ms` → `_milliseconds`, `By` → `_bytes`
 *   · a histogram becomes three series: `_bucket`, `_sum`, `_count`
 *
 * {@link prometheusName} is that translation, so the test computes the expected
 * Prometheus name from the declaration rather than from a second hand-written
 * list that can disagree with it.
 *
 * **Units are declared, and deliberately empty on counts.** The exporter appends
 * nothing for an empty unit, and the alternative — OTel's `1` for
 * "dimensionless" — maps to a `_ratio` suffix on gauges, which is the kind of
 * surprise this file exists to remove.
 *
 * ## What is NOT here
 *
 * The API's latency and error rate. Those come from
 * `http.server.request.duration`, which `@opentelemetry/instrumentation-http`
 * emits for free at the HTTP layer — see {@link HTTP_SERVER_DURATION_METRIC} and
 * the note on {@link METRICS.httpRequests} for why the SLO is built on that one
 * and the per-module breakdown on ours.
 */

/** How a metric behaves, which is what decides its Prometheus suffixes. */
export type MetricKind = 'counter' | 'gauge' | 'histogram';

/** One instrument, as the code creates it and as Prometheus will see it. */
export interface MetricDeclaration {
  /** The OTel instrument name, passed verbatim to `meter.create*`. */
  readonly name: string;
  readonly kind: MetricKind;
  /**
   * UCUM, or `''` for a plain count. Empty means the exporter appends no unit
   * suffix — see the header.
   */
  readonly unit: string;
  /** The attribute keys this instrument records. Every one is a closed set. */
  readonly attributes: readonly string[];
}

/**
 * The meter names, one per emitting area.
 *
 * A meter name becomes `otel_scope_name` on the exported series, so these are
 * how "which part of the platform emitted this" is answerable without adding an
 * attribute for it.
 */
export const METER_NAMES = {
  http: 'jeiger.http',
  entitlement: 'jeiger.entitlement',
  queue: 'jeiger.queue',
  commerce: 'jeiger.commerce',
  /** P47: PDD §17's Event funnel. */
  event: 'jeiger.event',
  /** P75: the dating funnel. */
  dating: 'jeiger.dating',
  /** P87d: `PROF-6`'s referral steps. */
  profile: 'jeiger.profile',
  /** P09's, restated here so the registry is complete rather than partial. */
  notification: 'jeiger.notification',
  /** P60: the authoritative half of PDD §17's Game row. `apps/game` meters as `jeiger-game`. */
  game: 'jeiger.game',
} as const;

/**
 * The `http.server.request.duration` histogram
 * `@opentelemetry/instrumentation-http` emits, named here because the API SLO
 * is built on it.
 *
 * Not a JEIGER instrument, so it is outside {@link METRICS} — but the burn-rate
 * rules in `infra/observability/alerts/api-slo.rules.yaml` reference it and the
 * dashboard test has to know that this one name is legitimate rather than a
 * typo for one of ours.
 *
 * **Why the SLO uses this and not `jeiger.http.server.requests`.** Ours is
 * recorded by a Nest interceptor, and a Nest interceptor runs *after* the
 * guards: a 401 from `JwtAuthGuard`, a 429 from the throttler, a 403 from
 * `RequiresGuard` and the terminal 404 in `bootstrap.ts` never reach it. For
 * "which module is busy" that does not matter. For "what fraction of responses
 * were 5xx" it matters entirely, and the HTTP-layer histogram sees every
 * response whatever produced it. Health probes are excluded from both, by
 * `ignoreIncomingRequestHook` in `telemetry/otel.ts`.
 */
export const HTTP_SERVER_DURATION_METRIC = 'http.server.request.duration' as const;

/** Every instrument JEIGER creates. */
export const METRICS = {
  /**
   * PDD §17's "RPS per module".
   *
   * `module` is the PDD §4 module that owns the controller, resolved once at
   * boot from Nest's own `ModulesContainer` — see `http-metrics.ts`. It is a
   * label PromQL cannot derive from `http.route`: `/api/v1/me/can` belongs to
   * `entitlement` and `/api/v1/me/impersonation` to `identity`, and no regex
   * over the path knows that.
   */
  httpRequests: {
    name: 'jeiger.http.server.requests',
    kind: 'counter',
    unit: '',
    attributes: ['module', 'method', 'status_class'],
  },

  /**
   * PDD §17's "entitlement deny reasons" — the one panel that explains *why*
   * people cannot do things, which is otherwise a question only a log search
   * answers.
   *
   * `reason` is a `DenyReason` (PDD §6 closes the set at six) or `none` on an
   * allow, so one series carries both the allow rate and the refusal mix.
   */
  entitlementDecisions: {
    name: 'jeiger.entitlement.decisions',
    kind: 'counter',
    unit: '',
    attributes: ['feature_key', 'decision', 'reason'],
  },

  /*
   * The BullMQ exporter (PDD §17 "Queues": depth/age per queue).
   *
   * Observable gauges rather than counters: a queue depth is a level, not an
   * accumulation, and BullMQ already holds the number — re-deriving it from
   * enqueue and complete counters would be a second, wrong answer.
   */
  queueWaiting: {
    name: 'jeiger.queue.waiting',
    kind: 'gauge',
    unit: '',
    attributes: ['queue'],
  },
  queueActive: {
    name: 'jeiger.queue.active',
    kind: 'gauge',
    unit: '',
    attributes: ['queue'],
  },
  queueDelayed: {
    name: 'jeiger.queue.delayed',
    kind: 'gauge',
    unit: '',
    attributes: ['queue'],
  },
  queueFailed: {
    name: 'jeiger.queue.failed',
    kind: 'gauge',
    unit: '',
    attributes: ['queue'],
  },
  /**
   * The dead-letter queue's depth.
   *
   * Its own instrument rather than a `state` attribute on the others, because
   * it is the one number that is *never* expected to be non-zero:
   * `deadLetterQueueName()` is where a job goes when it has exhausted every
   * attempt, and a settlement or a notification that never happened is
   * evidence somebody has to look at (`queue.constants.ts`).
   */
  queueDeadLetter: {
    name: 'jeiger.queue.dead_letter',
    kind: 'gauge',
    unit: '',
    attributes: ['queue'],
  },
  /**
   * How long the oldest waiting job has been waiting — PDD §17's alert
   * "queue age > 5 min".
   *
   * Age, not depth, is the honest question. A thousand jobs draining in ten
   * seconds is a healthy burst; one job sitting for an hour is a worker that is
   * gone, and the depth panel shows `1` for it.
   *
   * Seconds, so the alert threshold reads as `> 300` rather than `> 300000`.
   */
  queueOldestWaitingAge: {
    name: 'jeiger.queue.oldest_waiting_age',
    kind: 'gauge',
    unit: 's',
    attributes: ['queue'],
  },

  /**
   * PDD §17's Commerce row, both halves of it that exist today: "PaymentIntent
   * success/failure" and the "webhook failures" alert.
   *
   * One counter rather than two, because a Stripe webhook *is* how JEIGER
   * learns a PaymentIntent succeeded — `payment_intent.succeeded` is an
   * `event_type` on this series. `event_type` is collapsed to `other` outside
   * the handled set (`WebhookDispatcherService`'s routing table), so a provider
   * inventing event names cannot grow the cardinality of a Prometheus label.
   */
  commerceWebhooks: {
    name: 'jeiger.commerce.webhooks',
    kind: 'counter',
    unit: '',
    attributes: ['provider', 'event_type', 'outcome'],
  },

  /**
   * PDD §17's Commerce row, the two signals P77 brings: **settlement lag** —
   * "confirmed event to money moved" — in seconds, at two `stage`s (`charged`:
   * one share was taken; `paid_out`: the venue was paid), and **payout status**,
   * one increment per payout outcome (`paid`, `failed`, `held`). Both closed
   * label sets; never an event, a charge or a business id.
   */
  settlementLag: {
    name: 'jeiger.settlement.lag',
    kind: 'histogram',
    unit: 's',
    attributes: ['stage'],
  },
  settlementPayouts: {
    name: 'jeiger.settlement.payouts',
    kind: 'counter',
    unit: '',
    attributes: ['outcome'],
  },
  /** P78 · store-price parity (`storePriceParity`), one per recorded store charge. */
  storePriceParity: {
    name: 'jeiger.commerce.store_price_parity',
    kind: 'counter',
    unit: '',
    attributes: ['store', 'result'],
  },
  /**
   * P92a · `MON-5`: a ledger row written without a dimension its type requires
   * (`attributionGapsOf`), one per missing dimension. The row is still written;
   * this is how "100% attributed" is watched in production.
   */
  ledgerUnattributed: {
    name: 'jeiger.commerce.ledger_unattributed',
    kind: 'counter',
    unit: '',
    attributes: ['type', 'dimension'],
  },

  /**
   * PDD §17's Event funnel row — "created → sent → accepted → confirmed,
   * counter-proposal rounds, expiry rate" — as one counter (P47 · `CS-6`).
   *
   * A counter per *step*, not a gauge per state, for the reason P40 wrote on the
   * placeholder: a gauge of events in `Sent` cannot say what fraction reached
   * `Confirmed`. `step` is `EVENT_FUNNEL_STEPS` and `event_type` the two
   * cost-share kinds, both closed in `@jeiger/contracts`; no event id, ever.
   * The same steps land in `analytics_events` (`event_funnel.<step>`) for P89's
   * long-range reporting — Prometheus watches hours, Cassandra reports months.
   */
  eventFunnel: {
    name: 'jeiger.event.funnel',
    kind: 'counter',
    unit: '',
    attributes: ['step', 'event_type'],
  },

  /**
   * The dating funnel (P75 · `ANA-1`; feature map §34 "Dating funnels"): likes,
   * passes, SuperSwipes and Notes → matches → first move, and the verification
   * rates. `step` is `DATING_FUNNEL_STEPS`, closed in `@jeiger/contracts`; no
   * account, match or attempt id, ever. The same steps land in
   * `analytics_events` (`dating_funnel.<step>`), the Event funnel's shape.
   */
  datingFunnel: {
    name: 'jeiger.dating.funnel',
    kind: 'counter',
    unit: '',
    attributes: ['step'],
  },

  /**
   * Feature map §2 row 22's "referral analytics" (P87d · `PROF-6`): a profile
   * recommended, its link opened, accepted or turned off.
   *
   * `step` is `REFERRAL_STEPS`, closed in `@jeiger/contracts`; no account id
   * and no recommendation id, ever — the same steps land in `analytics_events`
   * (`referral.<step>`) where the row carries the recommendation and nothing
   * about a person, and the figures a console reports are recomputed from
   * `profile_recommendations` rather than read off this counter.
   */
  referralFunnel: {
    name: 'jeiger.profile.referrals',
    kind: 'counter',
    unit: '',
    attributes: ['step'],
  },

  /*
   * PDD §17's Game row, the half the API owns (P60 · `RPS-3`, `RPS-4`).
   *
   * The room (`apps/game`) sees what players see — rooms, reconnects, how long
   * a decided cycle took to appear. These are what the **authoritative** side
   * decided, and they exist whether or not a room was ever open: a cycle closed
   * by the deadline job with nobody connected is exactly the case the room
   * cannot count. Every attribute is a closed set from `@jeiger/contracts`; a
   * game id is never one.
   */
  /** `kind` is `RpsCycleResolution['kind']`: played, forfeit, replay, cancel, match_forfeit. */
  gameCyclesResolved: {
    name: 'jeiger.game.cycles.resolved',
    kind: 'counter',
    unit: '',
    attributes: ['kind'],
  },
  /** How a match ended: `decided`, `forfeit` (a decided match with a forfeited cycle last), `cancelled`, `fallback`. */
  gameMatchesEnded: {
    name: 'jeiger.game.matches.ended',
    kind: 'counter',
    unit: '',
    attributes: ['outcome'],
  },
  /** PDD §9.2's outage fallback, by `RpsFallbackReason`. The dashboard's "outage fallbacks". */
  gameFallbacks: {
    name: 'jeiger.game.fallbacks',
    kind: 'counter',
    unit: '',
    attributes: ['reason'],
  },
  /**
   * `closes_at` to the deadline job's decision, in seconds — how late the
   * authoritative timer ran. A healthy `game-forfeit` worker keeps this near
   * zero; a backlog shows here before a player notices. `outcome` is what the
   * job did with the window: `decided` it by the rules, or `fell_back` because
   * the game server had been away past the grace.
   */
  gameDeadlineLag: {
    name: 'jeiger.game.deadline.lag',
    kind: 'histogram',
    unit: 's',
    attributes: ['outcome'],
  },
  /**
   * Countdown reminders (`rps.reminders`), one count per job fate:
   * `scheduled`, `cancelled` (removed on commit), `sent`, `skipped_committed`,
   * `skipped_stale` (the window closed, resolved or moved before it ran).
   */
  gameReminders: {
    name: 'jeiger.game.reminders',
    kind: 'counter',
    unit: '',
    attributes: ['outcome'],
  },

  /*
   * P09's three (`NOT-1`, "delivery success by provider"). The instruments are
   * created in `modules/notification/notification-metrics.ts` and read from
   * here, so the registry is the whole inventory rather than the part P40 added.
   */
  notificationDeliveries: {
    name: 'jeiger.notification.deliveries',
    kind: 'counter',
    unit: '',
    attributes: ['channel', 'provider', 'outcome', 'template'],
  },
  notificationTriggers: {
    name: 'jeiger.notification.triggers',
    kind: 'counter',
    unit: '',
    attributes: ['template', 'enqueued'],
  },
  notificationProviderDuration: {
    name: 'jeiger.notification.provider.duration',
    kind: 'histogram',
    unit: 'ms',
    attributes: ['channel', 'provider', 'outcome'],
  },
} as const satisfies Record<string, MetricDeclaration>;

export type MetricId = keyof typeof METRICS;

/**
 * UCUM unit → the word the OTel-to-Prometheus translation appends.
 *
 * Only the units this codebase uses. An unknown unit is a build-time error
 * rather than a silent pass-through, because a metric whose Prometheus name
 * nobody predicted is a dashboard that draws nothing.
 */
const UNIT_SUFFIXES: Readonly<Record<string, string>> = {
  s: 'seconds',
  ms: 'milliseconds',
  By: 'bytes',
};

/**
 * The series name Prometheus will hold for an instrument.
 *
 * @param suffix for a histogram, which of the three derived series is wanted.
 * Ignored for counters and gauges, which have exactly one.
 */
export function prometheusName(
  metric: MetricDeclaration,
  suffix: 'bucket' | 'sum' | 'count' = 'bucket',
): string {
  const parts = [metric.name.replaceAll('.', '_')];

  if (metric.unit !== '') {
    const unit = UNIT_SUFFIXES[metric.unit];
    if (unit === undefined) {
      throw new Error(
        `no Prometheus spelling for unit "${metric.unit}" on ${metric.name}. ` +
          'Add it to UNIT_SUFFIXES in telemetry/metrics.constants.ts.',
      );
    }
    parts.push(unit);
  }

  if (metric.kind === 'counter') parts.push('total');
  if (metric.kind === 'histogram') parts.push(suffix);

  return parts.join('_');
}

/**
 * Every Prometheus series name the application can produce, histograms
 * expanded. What `test/infra/observability.test.ts` checks a dashboard against.
 */
export function allPrometheusNames(): readonly string[] {
  return Object.values(METRICS).flatMap((metric) =>
    metric.kind === 'histogram'
      ? (['bucket', 'sum', 'count'] as const).map((suffix) => prometheusName(metric, suffix))
      : [prometheusName(metric)],
  );
}
