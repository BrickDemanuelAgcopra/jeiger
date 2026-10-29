# `notification` module

**PRD areas:** `NOT-1` · **Implemented by:** P09 · TASK-009 ·
**Source of truth:** PDD §4, §12 · Feature map §32 · `docs/adr/ADR-016-notification-engine.md`

The one way JEIGER tells anyone anything. Every module from P10 onward — a verification link, an
invitation, an RPS result, a gift — announces it through `NotificationsService.trigger()`, and
everything after that is this module's: which channels, which locale, whether the user opted out,
which provider, when.

## The pipeline (PDD §12, in order)

```
trigger()  ──▶ [notification] ──▶ DispatchProcessor
                                    │ 2  template lookup      TemplateStore.resolve
                                    │ 3  audience             matchesAudience
                                    │ 4a preference           PreferencesService.allows
                                    │ 4b suppression          SuppressionService.isSuppressed
                                    │ 5  localization         the locale ladder, inside resolve
                                    │ 6  render               Handlebars → MJML
                                    │ 7  channel fan-out
                                    ▼ 8  delay                planDelay
                        [notification-email|sms|push|inbox] ──▶ ChannelProcessor
                                                                │ 9  throttle    ThrottleGate
                                                                │ 10 provider    the registries
                                                                │ 11 delivery log Cassandra
                                                                ▼ 12 retry       BullMQ
```

`trigger()` does **one** thing synchronously: validate against the catalogue and enqueue. The caller
is usually inside a request or a transaction, and resolving templates or opening an SMTP connection
there is how a checkout times out.

## What it owns

| File                          | Role                                                                              |
| ----------------------------- | --------------------------------------------------------------------------------- |
| `notifications.service.ts`    | `trigger()` — the whole public surface (`NotificationSender`)                     |
| `template-store.service.ts`   | lookup, the locale ladder, and the audited admin writes                           |
| `preferences.service.ts`      | per-category channel toggles; transactional templates bypass them                 |
| `suppression.service.ts`      | bounces, complaints, unsubscribes — nothing overrides these                       |
| `inbox.service.ts`            | the in-app channel, and the API behind `/me/notifications`                        |
| `notification-log.service.ts` | the two Cassandra delivery-log tables                                             |
| `notification-metrics.ts`     | delivery success by provider (PDD §17)                                            |
| `address.ts`                  | address normalisation, hashing, and the recipient key                             |
| `unsubscribe-token.ts`        | the signed, non-expiring, address-free one-click token                            |
| `pipeline/audience.ts`        | AND across dimensions, OR within one, unknown does not match                      |
| `pipeline/renderer.ts`        | Handlebars in an isolated environment, then MJML; the compiled-template cache     |
| `pipeline/deep-links.ts`      | one stored path → `jeiger://…` and `https://jeiger.com/…`                         |
| `pipeline/delay-policy.ts`    | immediate / scheduled / batched, and the job id that makes batching real          |
| `pipeline/throttle.ts`        | the two Redis fixed-window counters                                               |
| `providers/`                  | SMTP, SendGrid, Brevo, Telnyx (SMS + voice, ADR-175), the console sink, FCM, APNs |
| `devices/`                    | `device_tokens` — where a push goes, and `/me/devices` (P34)                      |
| `processors/`                 | the dispatch processor and the four channel processors                            |
| `seed/`                       | the catalogue as rows: Account with copy and enabled, everything else off         |

The **catalogue** — which templates exist, which family each belongs to, which channels it fans out
to, which variables a trigger must supply, and whether it is transactional — lives in
`packages/contracts/src/notification-templates.ts`, with the channel/category/policy vocabulary in
`notifications.ts`, because the Super Admin template editor validates the same shapes.

## The push channel (`NOT-1`, completed by P34)

P09 built the channel and left the transport as a seam, because device tokens are registered by
`apps/mobile`. Both halves now exist, and the shape is worth knowing because it is **not** the email
one:

- **`devices/` owns `device_tokens`.** A push token is a delivery address, not a session — it is
  deliberately not `identity`'s `user_devices`, which is the PDD §15 session binding. The token is
  stored in the clear because FCM and APNs are addressed by it; every lookup goes through
  `token_hash`, and no response or export carries the token, only a twelve-character digest prefix.
- **`token_hash` is unique across the table, not per user.** A handset that changes hands keeps its
  token, so a registration _moves_ the row. Two accounts holding one token is one person's
  notifications on another person's lock screen.
- **No trigger site knows any of this.** `DispatchProcessor` resolves a recipient's devices from
  `PushTokenDirectory` when the channel is `push` and the recipient has a `userId`. That is what
  makes push work for every catalogued push template without a caller changing.
- **`PushAdapter` is a fan-out, not a registry.** SendGrid and Brevo are interchangeable routes to
  one address; FCM and APNs are not — _the device_ chooses the vendor, so failing over would be
  sending an iPhone's token to Google. Either vendor being configured is enough, so Android can ship
  first.
- **A dead token is pruned, a slow vendor is retried.** Only FCM `UNREGISTERED` and APNs
  `410`/`BadDeviceToken` disable a row; a 429 or 503 leaves it alone. Any device receiving the push
  makes the job a success — retrying would re-deliver to the phones that already got it.

## Triggering a notification

```ts
constructor(private readonly notifications: NotificationsService) {}

await this.notifications.trigger({
  templateKey: 'account.verification',
  recipients: [{ userId, email, displayName, locale }],
  variables: { displayName, verifyUrl, expiresInHours: 24 },
  // Strongly recommended, and required in practice by anything reacting to a
  // domain event: ADR-003 makes every consumer at-least-once.
  idempotencyKey: `verify:${userId}`,
});
```

Nothing is imported — `NotificationModule` is `@Global()`. Adding a _new_ trigger means adding a
catalogue entry first, then seeding the row (`db:seed`), then writing the copy through
`/admin/notifications/templates`. A key that is not catalogued is refused synchronously.

## Rules worth knowing before changing anything here

- **Suppression always wins; preferences win except for a transactional template.** The seven
  Account templates are the only transactional ones, and they are transactional because a
  verification link the user cannot receive makes the account unverifiable. See ADR-016 and PRD §12
  question 14.
- **A refusal is logged, not dropped.** `suppressed`, `throttled`, `capped`, `opted_out`,
  `no_template`, `no_address`, `out_of_audience` are all rows in `notification_log`, because "why did
  this user not get the email?" is the question the log exists to answer.
- **Rendering happens at dispatch, not at delivery.** What lands on a channel queue is finished text,
  so an administrator editing copy cannot change a message already promised to a user.
- **The delivery log never holds an address.** `address_hash` is a SHA-256; a Cassandra keyspace has
  no column encryption.
- **A processor only runs where `forRoot({ processors: true })` says so.** `api-core` triggers;
  `notification-worker` delivers. That flag also controls the `BullModule.registerQueue` without
  which BullMQ never builds a worker and every job waits forever — silently.
- **A push has several addresses, so its adapter reports outcomes instead of throwing.** Every other
  adapter throws on failure, because a vendor failure is a BullMQ retry. "Three phones delivered and
  one token is dead" is the ordinary case for push, and a throw would lose the three successes;
  `PushAdapter` is what turns per-token outcomes back into a job result.
- **An idempotency key may contain colons; a BullMQ job id may not.** `jobIdFor` in
  `infra/queue/job-options.ts` is what reconciles the two, and the comment there says why it is not
  optional.

## Organizer broadcasts (`NOT-1`, `SOC-4`, P88a, ADR-112)

`broadcasts/` sends one organizer message to one audience of one group or event.

- **Who is in the audience is not this module's to read.** `BroadcastAudienceRegistry` is a
  dependency-free provider of this module. `GroupModule` (`group`) and `RsvpModule` (`event`) each
  register a source. A source says whether the subject exists, who may broadcast to it, and pages its
  people by account id.
  - An unregistered subject type is a 404.
  - A source that throws propagates.
- **`BroadcastModule`** holds the routes, the service, the store and the data-rights contributor. It is
  imported by `AppModule` and `ApiWorkerModule`, never by `notification-worker`, which has no
  `ProfileModule`.
- **`BroadcastJobsModule`** is the `broadcast` worker, in `api-worker` alone. Each job does one page:
  1. record the recipients (the primary key makes a redelivery harmless);
  2. trigger `events.organizer_broadcast` once, keyed on the page number;
  3. self-enqueue the next page.
- **The throttle** is two sliding windows counted from `organizer_broadcasts` under advisory locks
  (sender, then subject): `broadcast.subject_limit` and `broadcast.sender_limit`. A refusal is 429
  with `scope` and `resetsAt`.
- **Tracking** is recomputed:
  - recipients;
  - `inbox_items` found by the broadcast's deep link (never by notification id, which a retried
    page would re-mint);
  - `opened_at` from `GET /me/broadcasts/:id`.
- **The export carries no address** (PRD §12 q692).
- **`GET /broadcasts/rules`** (P88d) is what a composer is built from: `open` (the flag for this
  caller), the configured title and body lengths, and both throttle windows. Not behind the flag,
  because it is the read that says the flag is off. The surfaces are `apps/web`
  `/events/:id/broadcasts` and `/broadcasts/:id`, and `apps/business` `/g/:groupId/broadcasts`
  (ADR-112 amendment).

## Boundary rules (CLAUDE.md, Backend)

- Everything lives under this folder; other modules reach it through `NotificationsService`, which is
  one method and exposes no template row, preference or provider.
- Product rules — the provider order, the default locale, the deep-link origins, inbox retention —
  are `config` keys (`notification.*`), never constants here.
- Admin writes are audited inside their own transaction through `AuditService`, and
  `/admin/notifications/templates` carries `@AdminOnly()`.
- **No `@Requires()`**: PDD §6's `can()` decorator is P14's, and there is no feature key to decorate
  with — reading your own notifications is not a plan capability.

## Platform campaigns (P90d · TASK-090d, ADR-117)

`campaigns/` sends one platform email/push campaign to every account that **opted in to marketing** and
lives in one country or city.

- **Consent is a family.** `marketing` is in `NOTIFICATION_OPT_IN_CATEGORIES`, so
  `notificationPreferenceAllows` (and therefore `PreferencesService.allows`, the dispatcher's step) needs
  that family's `marketingOptIn` **and** the channel. It defaults off in every region. An unsubscribe link
  withdraws it.
- **The fan-out pages consent, then narrows by place.** `CampaignStore.optedInPage` keysets this module's
  own `notification_preferences`; profile's `PLACE_RESIDENTS.among` keeps the ids whose home is inside the
  place. It is a filter over ids it is handed, never a list of a place's people.
- **Email only through identity.** `ACCOUNT_CONTACTS.verifiedContactsOf` answers verified addresses of active
  accounts, to this fan-out and nothing else (q247 stays open for every other family). That is why
  `CampaignModule` is in `AppModule` and `ApiWorkerModule` and **never** in `notification-worker`, which
  holds no PII key material.
- **`CampaignJobsModule`** is the `marketing` worker (`api-worker`). Each page:
  1. records its count once (`marketing_campaign_pages`, through a CTE);
  2. triggers `marketing.campaign` keyed on the page, on every live attempt;
  3. self-enqueues the next page.
- **One campaign per place per window** (`marketing.campaign_limit`), under an advisory lock on the place.
  The send is `@RequiresIdempotencyKey()`, asks `permission.campaign.send`, and is refused while the flag
  `marketing_campaigns` is off for the place's country.
- **No table names a recipient.** Erasure detaches the operator who sent a campaign and keeps it.
- **Email ads (P106e, ADR-166).** An emailing page asks the ads module's `EMAIL_ADS` (`@Optional()`)
  which recipients carry which sponsored units and triggers once per group with its `ads` variable
  (`{ top, bottom }`, always present). The group with none keeps the page's key, the others append
  their group's; the fill remembers its decision, so a retried page keeps its groups and keys. The
  seeded copy guards with `{{#if ads}}{{#if ads.top.shown}}`, which renders for a release that sends
  no `ads` at all.

## Outbound webhooks (P91c · `INT-1`, ADR-120)

- **`webhooks/`**: a business's endpoints (`/businesses/:id/developer/webhooks`, `permission.developer.manage`)
  and the platform's (`/admin/integrations/webhooks`, `permission.api.*`, audited). A topic is a domain event
  about a business (`WEBHOOK_TOPIC_RULES`), projected onto its listed fields — never a user id.
- **`OutboundWebhooksJobsModule`** (`api-worker` only): `WebhookFanoutListener` creates one delivery per
  subscribed endpoint and event (UNIQUE, so a redelivered event creates nothing); the `webhooks` queue attempts
  it, claiming the row by the instant the job carries, and a receiver's failure is an attempt row and a
  rescheduled job, never a throw. `webhook-sweep` re-enqueues lost jobs and prunes finished deliveries.
- **The URL is a request from inside the network**: `https`, every resolved address public, checked at save
  and at every attempt, the socket pinned to the checked address, no redirects (`webhook-transport.ts`).
- **The signing secret** is `whsec_…`, shown once, sealed (AAD `webhook_endpoints.secret`), and signs
  `t=…,v1=…` over the exact body (`@jeiger/contracts/webhook-crypto`). A new topic needs a method on
  `WebhookFanoutListener`; the unit test fails until it has one.
