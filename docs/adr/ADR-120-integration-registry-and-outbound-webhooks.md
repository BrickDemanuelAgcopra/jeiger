# ADR-120 — The integration provider registry and outbound webhooks: failover is written down in advance, and a stranger's URL is a request from inside the network

- **Status:** Accepted
- **Date:** 2026-09-26
- **Task:** P91 · TASK-091c
- **Refs:** PRD `INT-1` · feature map §36 row 1 ("keys, rate limits, provider priority, webhooks (retries, logs),
  error logs"), §40 (Integrations) · PDD §4 (`config`, `notification`), §5.1, §14 · ADR-057 (`integrations.oauth`,
  `CREDENTIAL_VAULT`), ADR-116 §4 (the CMS push and its signature), ADR-118 (the public API) · PRD §12 questions
  766–779

## Context

TASK-091 was split four ways (ADR-118). 091c owns §36 row 1's operational half: a registry of the third parties
JEIGER calls, with "keys, rate limits, provider priority … error logs", and outbound "webhooks (retries, logs)".
The documents name families of provider and nothing else — no vendor for POS, CRM, reservations, analytics,
RTC or CDN; no rule for which webhook events exist or what they carry; no retry schedule. Four subsystems already
choose a vendor, each its own way: email (`notification.email_provider_order`, a real failover chain since P09),
AI (`ai.providers`, one vendor per capability, **no failover by design** — the header argues that which company
sees a user's text is a data-residency decision an outage must not remake), the geocoder
(`geo.geocoder_provider`, one vendor) and CAPTCHA (`security.captcha_provider`, one vendor, fails closed).

## Decision

### 1. Placement

The registry is `modules/config/integrations`: `IntegrationRegistryModule` (`@Global()`, imported by
`ConfigModule`, so every composition root that has `ConfigStore` has it — the email registry runs in
`notification-worker`, AI in the indexer) and `IntegrationsAdminModule` (`api-core`: `/admin/integrations/
{providers,errors}`), which is separate because it needs identity's `CREDENTIAL_VAULT` and `notification-worker`
does not load identity. Outbound webhooks are `modules/notification/webhooks` — they are something JEIGER tells a
third party — as `OutboundWebhooksModule` (`api-core`: routes), `OutboundWebhooksJobsModule` (`api-worker`: the
bus listener, the `webhooks` queue) and `OutboundWebhooksDataModule` (both: store, transport, `AUTH-6`).

### 2. A catalogue of named vendors, and a row that is the editable half

`INTEGRATION_PROVIDERS` (contracts) is the only place a provider key exists, keyed `<kind>.<name>` where `name`
is the subsystem's own adapter name. It holds **only vendors a document or an adapter names** (q766): the
unnamed families are in `INTEGRATION_KINDS` with no provider. Each entry says where its secret lives —
`environment` (a deployment value the row can never hold; the console shows whether it is deployed, by name,
never the value), `vault` (sealed on the row through `CREDENTIAL_VAULT`, AAD `integration_providers.credential`,
for Zapier and Mailchimp, which no environment variable exists for and no adapter yet reads — q775) or `none`
(Nominatim).

`integration_providers` holds `enabled`, `priority`, `rate_limit_per_minute`, `settings` and the sealed credential.
**No row is seeded**: a provider without one is enabled with no priority, which is exactly how every subsystem
behaved before — so the migration changes nothing until an administrator writes something. Rows are global;
`notification.email_provider_order` stays brand-scoped as the primary list (q777).

### 3. Failover is a decision written down in advance

The subsystem's own choice stays the **primary**. `integrationFailoverOrder` (pure, property-tested against a
reference) puts the primaries first, drops any an administrator **disabled**, then appends every enabled provider
of the kind **with a priority**, lowest first. So failover exists only where somebody wrote a secondary down —
which keeps the AI registry's residency argument rather than reversing it: the decision is made ahead of the outage instead
of by it.

- **Email** tries the chain in order (as since P09), skipping a provider over its ceiling.
- **Geocoder**: `none` is still the off switch and never fails over; otherwise each provider's own cache, ceiling,
  then vendor.
- **AI**: a secondary also needs a **model** for the capability in its row's settings (`ai.models` and a prompt's
  pinned model name the primary's — q768); `embed` never fails over (a vector from another model is not comparable
  with the index); an output guardrail is the answer's fault and does not fail over; one timeout budget covers the
  chain. A disabled primary resolves `disabled`, a fifth reason the AI console shows.
- **CAPTCHA** reads the switch, the ceiling and the log and **never fails over** (q767): a token is minted by one
  vendor's widget and no other vendor can verify it. A disabled or rate-limited provider fails closed
  (`unavailable`); `security.captcha_provider = 'none'` is still the way to turn the check off.

The admin write refuses a priority on a kind that reads none, models on anything but AI, a model for `embed` or
for a capability the vendor does not offer, and a credential for a provider whose secret is an environment value.

### 4. Ceilings, errors and caching

`acquire(key)` counts a Redis minute per provider against `rate_limit_per_minute` and **fails open** (q776): the
ceiling protects a vendor's quota, and a counting outage that stopped every email would be worse than a minute
over it. A refused provider is skipped like a failed one. `recordError` writes a **code** — `http_<status>`,
`timeout`, the error's class in snake case, `rate_limited` — never a vendor's message (which can carry a
recipient's address or a fragment of a prompt), never throws, and prunes rows past
`integrations.error_log_retention_days` as it writes, so the log needs no job. Rows are cached per process for
fifteen seconds; a failed read serves the last snapshot, or the seeded state.

### 5. Webhooks: topics are domain events about a business, projected

A topic is a catalogued domain event whose payload names the business it is about (eight: `business.updated`,
`review.created` about a business, `reservation.updated`, `waitlist.updated`, `service_lead.updated`,
`service_appointment.updated`, `gift.redeemed`, `gift.updated` — q772), so the fan-out decides "who hears this"
from the envelope and reads no other module's table. `WEBHOOK_TOPIC_RULES` lists each topic's fields; the payload
is `{id, eventId, topic, occurredAt, businessId, data}` with **exactly** those fields, and never a user id (q770).
A **business** registers endpoints under `/businesses/:id/developer/webhooks` (`permission.developer.manage`); the
**platform** registers its own in the console and they hear every business's events.

### 6. Deliveries: one per (endpoint, event), a claimed instant, a schedule, a log

A bus listener in `api-worker` inserts one `webhook_deliveries` row per active subscribed endpoint, `ON CONFLICT
DO NOTHING` on `(endpoint_id, event_id)`, and enqueues its first attempt; a redelivered event creates nothing. The
deadline is the column `next_attempt_at`; the delayed job carries the instant it was scheduled for and is keyed on
it (P82a), and an attempt **claims** the row with one conditional update on that instant, pushing the column out
by a lease — a stale job, a duplicate and the sweep reduce to one. Nothing is held open across the request. Any
2xx is delivered; a 3xx is a failure (redirects are never followed). A receiver's failure is an attempt row and a
rescheduled job, never a thrown error, so BullMQ's own retries are for JEIGER's failures only. The schedule is
`webhooks.retry_schedule_seconds` (`[60, 300, 1800, 7200, 21600, 43200]` — seven attempts over ~20 hours); spent,
the delivery is `failed`, and a person can resend it with a fresh schedule. Failing endpoints are **not**
disabled automatically (q773). `webhook_delivery_attempts` is append-only by trigger on UPDATE; retention
(`webhooks.delivery_retention_days`) deletes finished deliveries, their attempts cascading, in a five-minute sweep
that also re-enqueues any pending delivery whose job was lost. Deleting an endpoint deletes its log (q778).

### 7. Signatures: the CMS push's shape

`t=<unix>,v1=<hex HMAC-SHA256(secret, "<t>.<body>")>` in `x-jeiger-signature`, over the exact bytes sent, with
`x-jeiger-webhook-id` (stable across retries) and `x-jeiger-webhook-topic`. The HMAC moved into one node-only
file, `signed-payload.ts`; `@jeiger/contracts/cms-crypto` and the new `@jeiger/contracts/webhook-crypto` each
delegate to it under their own tolerance, and a property test holds them equal. The secret (`whsec_…`, 256 bits)
is shown **once**, on create and on rotate, and stored **sealed** (AAD `webhook_endpoints.secret`) rather than
hashed, because every delivery must sign with it. Rotation replaces it at once (q771).

### 8. A stranger's URL is a request from inside the network

Server-side request forgery is the defining risk of the feature, so a webhook URL must be `https`, carry no
credentials or fragment, use 443 or a port ≥ 1024, and **every** address its host resolves to must be outside
RFC 6890's special-purpose ranges (loopback, private, link-local and the metadata address, CGNAT, multicast,
reserved, and the IPv6 equivalents, IPv4-mapped judged as IPv4) — a record set mixing one public and one internal
address is refused whole. It is checked when saved and again at every attempt, and the socket connects to the
**address that was checked** through a `lookup` override (the CMS push's technique), so a name that answers
differently to the check and the connection (DNS rebinding) still reaches the public one; `Host`, SNI and
certificate verification stay the name's. `WEBHOOKS_ALLOW_PRIVATE_TARGETS=true` lifts the address and scheme rules
for a development receiver and is ignored under `NODE_ENV=production` (q779).

### 9. Switches

`outbound_webhooks` (flag, empty `gates`, shipped off — §29 sells no tier, q774) is asked by the service at the
two acts that **begin** something: registering an endpoint and fanning an event out. Listing, editing, disabling,
rotating, deleting, resending and a retry already queued are never gated. The fan-out asks it with no context, so
a flag targeted at a country or plan resolves off there (q769).

## Consequences

- A fresh deployment calls every vendor exactly as before and sends no webhook.
- `api-worker` gains the `webhooks` queue (Helm snapshots regenerated) and eight bus consumers in one class.
- A catalogued topic needs a method on `WebhookFanoutListener`; a unit test fails until it has one.
- Adding a provider or a topic changes a catalogue-built CHECK, which needs its own migration (P75).

## References

`packages/contracts/src/{integrations,outbound-webhooks,signed-payload,webhook-crypto,cms-crypto}.ts`;
`apps/api/src/modules/config/integrations/*`; `apps/api/src/modules/notification/webhooks/*`; the four registries
(`notification/providers/email-provider.registry.ts`, `geo/geocoding/geocoding.service.ts`,
`ai/providers/provider-registry.service.ts` + `ai/ai.service.ts`, `identity/captcha/captcha.service.ts`); migration
`1789008400000-IntegrationsAndWebhooks`; tests `test/modules/config/integrations.test.ts`,
`test/modules/notification/webhooks.test.ts`, `test/integration/webhooks.integration.test.ts`,
`packages/contracts/test/{integrations,outbound-webhooks}.test.ts`.
