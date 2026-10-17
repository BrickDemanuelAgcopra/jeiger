# ADR-016 — Notification engine: transactional bypass, hashed suppression, per-channel queues

- **Status:** Accepted
- **Date:** 2026-09-07
- **Task:** P09 · TASK-009
- **Refs:** PRD `NOT-1` · PDD §12, §5.1, §16, §17 · Feature map §32, §36 · CLAUDE.md (Background work, Security, Data)

## Context

PDD §12 fixes the pipeline's twelve steps and feature map §32 fixes the columns an administrator
edits. Neither says what a delay policy, an audience rule or a throttle _is_, which of the twelve
steps a user may switch off, or where a suppressed address is stored. Those are the decisions P09
had to make, and they are the ones a later prompt would otherwise make differently.

## Decision

### 1. Suppression always wins; preferences win except for a transactional template

The two halves of step 4 obey different rules, and the asymmetry is deliberate.

- **Suppression** — a bounce, a complaint or an unsubscribe — stops the message whatever the template
  says. Continuing to send to a hard-bounced address or to someone who complained is what gets a
  sending domain blocklisted; it is not a product decision anyone is allowed to override.
- **Preferences** are honoured for every template _except_ the seven the catalogue marks
  `transactional`. A verification link the user cannot receive because they muted "account" email
  makes the account unverifiable, and an OTP is the second factor of a login they are performing
  right now.

Only the Account family is transactional, and `notification-templates.test.ts` asserts that both
ways — a widened flag would silently resurrect messages a user switched off. Recorded as PRD §12
question 14.

### 2. The suppression list holds hashes, not addresses

`suppression_list` is keyed by `(channel, sha256(normalised address))` and has no plaintext column;
a database CHECK constraint refuses anything that is not 64 hex characters. Everything the list is
for — "is this address suppressed?", "record the bounce this webhook reported", "honour this
unsubscribe token" — is an exact-address lookup, which a hash answers. Storing the address would add
a PII column to encrypt, rotate and erase (`AUTH-8`) in exchange for nothing.

The cost is that the Super Admin cannot _browse_ the list by address; they can check one. The same
hash is in the unsubscribe token and in `notification_log.address_hash`, so a link sitting in a mail
provider's logs is not an email address sitting in a mail provider's logs. Recorded as PRD §12
question 15.

Normalisation is conservative and shared (`address.ts`): an email is lower-cased and trimmed and
nothing else. No dot-stripping and no `+tag` removal — those are Gmail's rules, not SMTP's, and
applying them would make two different people at most providers one suppression entry.

### 3. Delay, throttle and frequency cap are three separate, typed columns

`delay_policy` is a discriminated union (`immediate` / `scheduled(delayMinutes)` /
`batched(windowMinutes)`) rather than three nullable columns, because each number only means
something inside one case. Batching is made real by the **job id**: a batched job is keyed on
`(template, channel, recipient, windowStart)`, and BullMQ refusing a second job with an existing id
is what collapses twelve triggers into one message. Without that, `batched` would only mean "late".

`throttle_json` caps one template across all recipients; `frequency_cap` caps one recipient for one
template. Both are needed: a throttle of 1 000/hour still lets one unlucky user receive a thousand.
Both are fixed windows aligned to the epoch, so every replica computes the same boundary from the
clock alone.

**A Redis failure lets the message through**, which is the opposite of the flags module. A flag
exists to keep something hidden, so its safe direction is off; a throttle exists to protect a
provider from a burst, and failing it closed would let a Redis blip stop every verification email in
the system.

### 4. Credentials decide provider availability; configuration decides the order

An email adapter is _available_ when its credential env var is present — a deployment fact. The
order is `notification.email_provider_order`, a `config` row resolvable per brand, filtered to the
available adapters. If that leaves nothing, `EMAIL_PROVIDER` is used, which is what makes local
development work without a config row: the order is `[sendgrid, brevo]`, neither has a key, and
`EMAIL_PROVIDER=smtp` points at Mailpit.

**Amended by TASK-112 (2026-10-17, PRD §12 q1222):** the default order is `[smtp, sendgrid, brevo]`.
Staging and production send through Amazon SES's SMTP interface with the same `smtp` adapter that is
Mailpit locally (`SMTP_URL`, sealed into `notification-worker` only), and SendGrid and Brevo stay as
unconfigured fallbacks, so a key sealed for either later is a failover rather than a new primary.
Migration `EmailProviderOrderSmtpFirst` moves a seeded, unedited global row to the new order; the
`EMAIL_PROVIDER` fallback above still covers a row (a brand's, or an edited one) that leaves `smtp` out.

Failover is per message and only over a _throw_: a vendor that accepted the message is done. SMS has
no failover chain — a second vendor is a second sender identity, a second set of opt-out records and
a second compliance registration, and PDD §12 names one.

### 5. Rendering is Handlebars, then MJML, at dispatch

Handlebars first so a `{{#if}}` can wrap an `<mj-section>` and a value is HTML-escaped before MJML
lays it out. The environment is `Handlebars.create()` with `knownHelpersOnly` and prototype access
off, because a template body is administrator-supplied input; MJML runs with `ignoreIncludes`,
because `mj-include` reads the filesystem and a template is a database row.

The three URLs the _engine_ builds — both deep-link surfaces and the unsubscribe link — are marked
`SafeString`. Handlebars escapes `=` to `&#x3D;`, which an HTML parser decodes again but a
plain-text SMS, an email's text alternative and the `List-Unsubscribe` header do not.

Rendering happens in the **dispatch** step, so what lands on a channel queue is finished text: an
administrator editing copy cannot change a message already promised to a user, and a scheduled job
that outlives a template deletion still sends what it said it would.

### 6. Versioned templates are a counter plus `admin_audit`, not a history table

`CFG-2` already requires every admin mutation to write an immutable `admin_audit` row carrying
`before` and `after` — that _is_ the history, in the place an auditor already looks. A second table
would be a copy of it that can disagree with it. What `version` adds is a cheap identity for the
current body, which the renderer's compiled-template cache is keyed by and the delivery log records:
"which wording did this user actually receive?" is answerable, and an edit is visible on the next
send in every replica with no invalidation message to lose.

### 7. One queue per channel, and processors only in the worker

PDD §12 asks for queues per channel and the reason holds up: an SMTP relay that is slow must not
hold up a push, and an SMS outage should drain its own backlog and nobody else's. A dispatch queue
sits in front of the four, so `trigger()` is one enqueue however many recipients there are.

`NotificationModule.forRoot({ processors })` is the split between the deployables: `api-core`
triggers, `notification-worker` delivers (PDD §16). That flag also controls a
`BullModule.registerQueue` call that is load-bearing and easy to miss — `forRootAsync` registers only
the shared configuration, while `registerQueue` is what pulls in BullModule's core module and its
explorer, and the explorer is what turns a `@Processor()` provider into a running `Worker`.

### 8. The delivery log records refusals as fully as successes, and has no TTL

Every terminal outcome writes to `notification_log` (partitioned by recipient, clustered newest
first) and `notification_log_by_id`. Logging the refusals is the point: "why did this user not get
the email?" is the question, and a log of successes cannot answer it. `default_time_to_live` is 0
because no design document states a retention period for delivery logs, and silently expiring
evidence of what was sent is not a default worth guessing — recorded as PRD §12 question 16.

The write **never fails a delivery**: it is evidence of something that already happened, and throwing
would turn a Cassandra blip into a retried job and therefore a second email.

## Consequences

- Every module from P10 onward reaches the engine through one method and cannot see a template row,
  a preference or a provider — so the pipeline stays one implementation.
- Adding a trigger is: a catalogue entry, a seeded row, then copy written in the admin console. A key
  that is not catalogued is refused synchronously, in the caller's own test.
- The Super Admin cannot browse the suppression list by address. If that turns out to be needed, it
  is a _new_ decision with a PII column attached, not a tweak.
- `notification-worker` is a real deployable from here: `src/notification.ts` is a Nest application
  context with shutdown hooks, and `worker-entrypoint.ts` now stands in for two roles rather than
  three.
- Two working defaults ship without a documented source — inbox retention (365 days) and the absence
  of a delivery-log TTL — and both are configuration or a one-line `ALTER`, so product can reverse
  either without a deploy.

## References

- PRD §12 questions 14–16 and §12.1.
- `apps/api/src/modules/notification/README.md` — the module's own map.
- `apps/api/test/integration/notification-pipeline.integration.test.ts` — the three acceptance
  criteria, and the test that caught the missing `registerQueue`.
