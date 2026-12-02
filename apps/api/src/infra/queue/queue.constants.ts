/**
 * Queue names and the dead-letter convention (CLAUDE.md, Background work).
 *
 * The list is closed and typed so a producer and its processor cannot disagree
 * about a name — a typo there produces a queue nothing drains, which looks
 * exactly like a worker that is down.
 *
 * Every name here is traceable to a documented background job:
 *   settlement, reminders, forfeit resolution, indexer, nightly quota
 *   reconciliation, and the 28-day soft-delete → hard erasure sweep
 *   (CLAUDE.md, Background work; PDD §12, §13, §15).
 */

export const QUEUE_NAMES = [
  /** Cost-share and RPS-loser settlement, T-24h scheduling (CS-8, PAY-3). */
  'settlement',
  /**
   * The PDD §12 pipeline's first stage: one job per trigger, which resolves the
   * template, the audience and each recipient's preferences and then fans out
   * onto the four channel queues below.
   */
  'notification',
  /*
   * One queue per channel, as PDD §12 requires ("BullMQ queues per channel").
   * Not one queue with a `channel` field: the channels have incompatible
   * failure profiles — an SMTP relay that is slow must not hold up a push, and
   * an SMS provider outage should drain its own backlog and nobody else's.
   */
  'notification-email',
  'notification-sms',
  'notification-push',
  'notification-inbox',
  /**
   * Cost-share invitation expiry (`CS-7`, PDD §8.1 `invite_expiry_hours`), P45.
   *
   * Its own queue rather than a job name on `reminder`: an expiry *moves state*
   * — it is the job that turns an unanswered event into `Expired` — while a
   * reminder only tells somebody something. Like `billing`, its normal state is
   * full of delayed jobs that are not due yet (seventy-two hours by default).
   */
  'costshare',
  /** Event, RSVP and RPS-cycle reminders (NOT-2, RPS-4). */
  'reminder',
  /** RPS cycle deadlines resolved with no client connected (PDD §9.2). */
  'game-forfeit',
  /**
   * `RPS-7`'s nightly aggregation (P64): player statistics, the leaderboards,
   * the RPS badges and the cheat scan. Drained by `api-worker` alone.
   */
  'game-standings',
  /**
   * Match first-move deadlines and the "expiring match" notice (`DATE-4`,
   * PDD §10 "`matches(expires_at)` + delayed jobs"), P67.
   *
   * Its own queue rather than a job name on `reminder`, for the reason
   * `costshare` has one: an expiry *moves state* — it turns an unanswered
   * match into `expired` — while a reminder only tells somebody something.
   * Its normal state is full of delayed jobs that are not due yet.
   */
  'dating-match',
  /**
   * The Discover warm-up (`DATE-3`, feature map §15 "scheduler"), P68. Builds
   * the next day's Recommended set for recent Discover users; bookkeeping,
   * never correctness — a set missing at read time is built by the read.
   */
  'dating-discover',
  /**
   * The consumables wallet's expiry sweep (`PAY-2`, feature map §29 "credit
   * expiry"), P68. Expiry is settled lazily under the wallet lock on every
   * touch; this writes the `expire` rows for wallets nobody touched.
   */
  'wallet',
  /**
   * The gift breakage sweep (`HOME-5`, PDD §13 "breakage policy after
   * `gift.expiry_days`"), P76. Expiry is settled lazily under the gift's row
   * lock on every touch; this settles the gifts nobody touches.
   */
  'gift',
  /**
   * Advertising (`ADS-1`, PDD §13), P79: the minutely copy of the Redis pacing
   * counters into `ad_daily_stats` (and the closing of campaigns whose window
   * ended), and the daily invoicing of completed days of auction spend.
   */
  'ads',
  /** CDC into OpenSearch (PDD §11). */
  'indexer',
  /**
   * The nightly "People also search for" build (`SRCH-4`, P83e), drained by
   * `api-worker` since TASK-108z. It ran on `indexer` until then, and the
   * indexer's PostgreSQL role is SELECT-only, so every build was refused
   * `permission denied for table search_related_queries` (prod and staging,
   * 2026-10-17). Its own queue because `IndexerProcessor` drains every job on
   * `indexer`: a job name cannot pick its worker, a queue can.
   */
  'search-discovery',
  /** Media transcode and the moderation pipeline (MED-1). */
  'media',
  /**
   * Rolling up `product_action_log` into `product_stats` (PDD §7 step 4,
   * `HOME-6`).
   *
   * Its own queue rather than a job name on `indexer`, for the reason the four
   * notification channels have their own: incompatible failure profiles. This
   * is the highest-frequency producer in the system — a card action can enqueue
   * one — and a backlog of roll-ups must not sit in front of a reindex, which
   * is what a search result depends on.
   *
   * It is also the one queue whose jobs are *deliberately delayed*: the debounce
   * is `PRODUCT_STATS_DEBOUNCE_MS` plus the job id, so a burst of a thousand
   * likes on one product enqueues one job rather than a thousand.
   */
  'product-stats',
  /** Weekly quota reset and nightly reconciliation (PLAN-2). */
  'quota',
  /** 28-day soft-delete → hard erasure across every store (AUTH-6, PDD §15). */
  'erasure',
  /**
   * Building the location hierarchy from a GeoNames dump (`GEO-1`, P15).
   *
   * Its own queue rather than a job name on an existing one: it downloads
   * several megabytes and writes tens of thousands of rows over minutes, and a
   * run of it must not sit in front of a reminder or a settlement.
   */
  'geo-import',
  /**
   * Building a GDPR/CCPA subject-access export (`AUTH-6`).
   *
   * Its own queue rather than a job name on `erasure`, for the reason the four
   * notification channels have their own: the two have incompatible failure
   * profiles. An export reads every store for one account and writes a file;
   * an erasure deletes across four stores and must not be delayed behind a
   * backlog of exports, because its deadline is a legal one.
   */
  'data-export',
  /**
   * Deleting messages a retention period has aged out (`SOC-1`, `INB-1`;
   * feature map §19, §24).
   *
   * Its own queue rather than a job name on `erasure`, for the reason
   * `data-export` has one: the two have incompatible failure profiles and
   * incompatible deadlines. An erasure is a legal obligation about one account
   * and must not sit behind a sweep of every dormant conversation on the
   * platform — and a retention run that fails is a compliance question about
   * the *platform*, which an operator should find in its own dead-letter queue
   * rather than among the erasures.
   */
  'messaging-retention',
  /**
   * Failed-payment recovery (`PLAN-3`, feature map §29), P26.
   *
   * Its own queue rather than a job name on `settlement`, for the reason the
   * four notification channels have their own: incompatible failure profiles
   * and incompatible *timescales*. A settlement runs within hours of an event;
   * a dunning retry is deliberately delayed by
   * `billing.dunning_schedule_hours` — a day, three days, a week — so this
   * queue's normal state is "full of jobs that are not due yet", which is
   * exactly the state an operator must not confuse with a worker that is down.
   */
  'billing',
  /**
   * Archiving Stripe's invoice PDFs into the private bucket (feature map §28
   * "invoices (PDF)"), P26.
   *
   * Its own queue rather than a job name on `billing`, because it downloads a
   * file and writes to object storage — an S3 outage must not sit in front of a
   * payment retry, and a backlog of archiving is a reporting inconvenience
   * while a backlog of retries is revenue.
   */
  'invoice',
  /**
   * Creating the upcoming occurrences of repeating events (`EVT-8`), P49.
   *
   * Its own queue rather than a job name on `reminder`, because it *writes
   * events* — a run inserts rows, publishes `event.published` and wakes the
   * indexer — while a reminder only tells somebody something; a backlog of one
   * must not delay the other.
   */
  'event-series',
  /**
   * Pushing events into connected Google Calendars (`EVT-9`), P49.
   *
   * Its own queue because every job calls a third party: a Google outage fills
   * this queue with retries, and those must not sit in front of anything that
   * JEIGER alone decides.
   */
  'calendar-sync',
  /**
   * Deleting event comments and chats past their retention period (`EVT-9`,
   * `SOC-4`), P50.
   *
   * Its own queue because it deletes: a slow Cassandra partition drop must not
   * delay a series materialising, and a retention run that fails belongs in its
   * own dead-letter queue where a compliance question can find it.
   */
  'event-content-retention',
  /**
   * TASK-251b (`EVT-23`, q1479): calling off friendly games with too few
   * players inside their call-off window. Its own queue because it cancels
   * events: a failed pass belongs in its own dead-letter queue.
   */
  'event-occasion-call-off',
  /**
   * Group statistics and organizer reputation (`GRP-4`), P50.
   *
   * Its own queue because both are read models recomputed in bulk; a long
   * nightly pass must not sit in front of work people are waiting for.
   */
  'group-insights',
  /**
   * Comparing a verification selfie with the profile's photos (`VER-1`), P70.
   *
   * Its own queue because each job calls a comparison vendor once one is
   * chosen; a vendor outage fills it with retries, and those must not sit in
   * front of anything JEIGER alone decides.
   */
  'verification',
  /**
   * The Restaurant Suite's timers (`RST-1`), P81: reservation reminders, a
   * notified waitlist party's claim window, and the hold sweep.
   *
   * Its own queue because the claim window moves state (an unclaimed table
   * becomes a no-show) and its normal state is full of delayed reminders a day
   * out; neither belongs in front of another module's work.
   */
  'restaurant',
  /**
   * Paid tournament entry (`TRN-5`), TASK-244c: the sweep that re-reads card
   * shares whose webhook was lost, releases lapsed holds, retries failed
   * refunds and pays organizers out after a tournament ends. Its own queue
   * because it moves money for a module no other queue serves.
   */
  'tournament',
  /**
   * The AI receptionist (`AIP-1`), P99a: transcribing and summarising a
   * finished call's recording, and the retention sweep that deletes old
   * recordings and erases old calls' words.
   *
   * Its own queue for `business-digest`'s reason — a transcription waits on a
   * vendor — and because the sweep deletes objects at the telephony provider,
   * whose outage must not hold up anybody else's work.
   */
  'receptionist',
  /**
   * Business posts (`PAGE-1`), P82: the delayed publish and expiry of a
   * scheduled post, the promotion fan-out to a business's followers, and the
   * bookkeeping sweep.
   *
   * Its own queue rather than a job name on `reminder` for the reason
   * `costshare` gives: publishing and expiring **move state**, while a
   * reminder only tells somebody something — and its normal condition is a
   * queue full of delayed jobs that are not due for weeks, which must not sit
   * in front of work that is.
   */
  'business-post',
  /**
   * The business digest (`BIZ-6`, `AI-1`), P84b: one model call per listing
   * producing its summary, its review highlights and its Popular Offerings,
   * plus the nightly pass that rebuilds the stale ones and withdraws the ones
   * whose reviews have gone.
   *
   * Its own queue for a reason none of the others has: **every job waits on a
   * vendor**, for up to `business.ai_digest_timeout_ms`. On any shared queue
   * one slow model call would sit in front of work somebody is waiting for.
   */
  'business-digest',
  /**
   * `INB-1`'s AI lead summary, P84b: the one line at the head of a quote
   * request in the business inbox, written after the lead's thread opens.
   *
   * Here for `business-digest`'s reason — it waits on a vendor — and named
   * after the module rather than the job, because `modules/services` has had
   * no background work until now and will have more.
   */
  'services',
  /**
   * The RPS trash-talk bot (`RPS-8`, `AI-1`), P84c: one model call per resolved
   * cycle, producing the one line both seats are shown.
   *
   * Emphatically **not** `game-forfeit`, which is where a cycle's deadline job
   * lives. That queue decides matches; this one writes jokes, and a joke that
   * waits `rps.trash_talk_timeout_ms` on a vendor must never sit in front of
   * the forfeit that confirms somebody's event — the `business-digest`
   * argument, sharpened by what the other queue does.
   */
  'game-banter',
  /**
   * The Deception Detector's nightly pass (`TS-3`), P85b: re-score the accounts
   * `modules/trust` has heard something about inside
   * `trust.deception_lookback_days`, and file a case for the ones over
   * `trust.detector_thresholds.deception`.
   *
   * Its own queue rather than a job name on `verification`, for the reason
   * `game-standings` has one: a nightly aggregation that walks thousands of
   * accounts must not sit in front of a selfie somebody is waiting on, and a
   * comparison vendor's outage must not fill this queue with retries.
   */
  'trust-detection',
  /**
   * `REV-3`'s recognition engine and `REV-2`'s Review of the Day (P85c).
   *
   * Two steps on one schedule (`review.recognition_cron`), the
   * `group-insights` arrangement: recompute every recent reviewer's Elite and
   * first-to-review badges through `EARNED_BADGES`, then pick the day's review.
   * Its own queue for `game-standings`' reason — a pass that walks every
   * reviewer must not sit in front of work somebody is waiting on.
   */
  'review-recognition',
  /**
   * `RSVP-2`'s claim windows and `RSVP-3`'s attendance retention (P86a).
   *
   * Its own queue rather than a job name on `reminder`, for the reason
   * `costshare` and `dating-match` have one: a lapsing claim window **moves
   * state** — it takes somebody's held place back and gives it to the next
   * person — while a reminder only tells somebody something. Its normal state,
   * like theirs, is full of delayed jobs that are not due yet.
   */
  'rsvp',
  /**
   * Organizer broadcasts (`NOT-1`), P88a: the fan-out that walks a group's or
   * an event's people a page at a time and triggers one notification per page.
   *
   * Its own queue rather than a job name on `business-post`, whose fan-out is
   * the same shape: a two-thousand-member group's broadcast is ten pages of
   * reads against another module's table, and it must not sit in front of a
   * scheduled post that is due now — nor the other way round.
   */
  'broadcast',
  /**
   * The CMS's revalidation push (`CMS-1`), P90: after a publish, tell every
   * consumer-web pod which cache tags to drop.
   *
   * Its own queue because each job makes network calls into another
   * deployable; a web rollout that refuses them for a minute fills it with
   * retries, and those must not sit in front of anybody else's work.
   */
  'cms',
  /**
   * `ANA-1`'s rollups (P89): the hourly roll of the event stream and the
   * nightly recompute from every owning module. Drained by `api-worker`
   * alone. Its own queue because the nightly pass reads every module's tables
   * for several days and must not sit in front of anything a person is
   * waiting on.
   */
  'analytics',
  /**
   * Platform marketing campaigns (`CMS-1` §35 row 6), P90d: the fan-out that
   * walks the accounts opted in to marketing a page at a time, keeps those in
   * the campaign's country or city, and triggers one notification per page.
   * Its own queue so a campaign to a whole country never sits in front of an
   * organizer's broadcast about tonight — nor the other way round.
   */
  'marketing',
  /**
   * The public API's metering (`MON-3`), P91: the minutely copy of the Redis
   * call counters into `api_usage_daily` and the hourly monthly rollup.
   * Drained by `api-worker` alone. Its own queue so a slow rollup over every
   * integration's month never sits in front of anything a person waits on.
   */
  'public-api',
  /**
   * The Certified Partner Program's billing run (`MON-3`), P106b: the hourly
   * job that raises each member's monthly statement, charges it off-session and
   * reconciles charges in flight. Drained by `api-worker` alone. Its own queue
   * so a month's first run over every member never sits in front of anything
   * a person waits on.
   */
  'partners',
  /**
   * Affiliate payouts (`MON-4`), TASK-106i: the hourly job that decides what
   * each partner is owed and pays it over Connect, retrying failed transfers.
   * Drained by `api-worker` alone. Its own queue so a run over every partner
   * never sits in front of anything a person waits on.
   */
  'affiliates',
  /**
   * Data licence invoicing (`MON-3`), TASK-106j: the hourly job that raises
   * each licence's invoices for the periods it owes, charges them off-session
   * and reconciles charges in flight. Drained by `api-worker` alone. Its own
   * queue so a run over every licence never sits in front of anything a
   * person waits on.
   */
  'data-licensing',
  /**
   * White-label brands' rev-share (`MON-4`), TASK-107i: the hourly job that
   * accrues each brand operator's share of JEIGER's fee on every brand charge
   * settled since the last run, reverses it with each refund, and pays it out
   * over Connect, retrying failed transfers. Drained by `api-worker` alone, in
   * `commerce` beside the `transactions` it reads. Its own queue so a run over
   * every brand never sits in front of anything a person waits on.
   */
  'brand-rev-share',
  /**
   * SDK licensing's metering (`MON-4`), TASK-107c: the minutely copy of the
   * Redis engine-call counters into `sdk_usage_daily` and the hourly rollup
   * per licence and engine. Drained by `api-worker` alone. Its own queue so a
   * rollup over every licence never sits in front of anything a person waits on.
   */
  'sdk',
  /**
   * Outbound webhooks (`INT-1`), P91c: one delayed job per delivery attempt,
   * scheduled from the delivery's own `next_attempt_at`, plus the sweep that
   * re-enqueues an attempt whose job was lost. Drained by `api-worker` alone.
   * Its own queue because each job is a request to a server a business chose,
   * and a slow one must never sit in front of anything JEIGER itself sends.
   */
  'webhooks',
  /**
   * Calls (`SOC-3`), TASK-104a: a ring nobody answered (`missed`) and a call
   * that reached its cap (`limit`), one delayed job each. Drained by
   * `api-worker` alone. Its own queue because a ring timeout is due in
   * seconds and must never wait behind a sweep, a fan-out or a webhook.
   */
  'calls',
] as const;

export type QueueName = (typeof QUEUE_NAMES)[number];

/**
 * Where a job goes when it has failed every attempt.
 *
 * A separate queue rather than BullMQ's `failed` set, because the failed set is
 * trimmed by `removeOnFail` and is not something a worker can drain. A job that
 * exhausted its retries is evidence — a settlement that never happened, a
 * notification nobody received — and it has to survive until someone has looked
 * at it (CLAUDE.md: idempotency + retries + DLQ).
 */
export function deadLetterQueueName(queue: QueueName): string {
  return `${queue}.dead-letter`;
}

/** Namespaces every BullMQ key, so a shared Redis cannot mix two apps' jobs. */
export const QUEUE_KEY_PREFIX = 'jeiger:bull';
