# ADR-021 — Plans, the entitlement matrix, quotas and the `can()` pipeline

**Status:** Accepted · **Date:** 2026-09-08 · **Prompt:** P14 · TASK-014
**Requirements:** `PLAN-1` (one plan builder for fourteen plans across three audiences), `PLAN-2` (data-driven entitlement matrix, weekly reset scheduler, credit expiry)
**Refs:** PRD §5.3 (the universal design rule), §12 · PDD §5.1, §5.2, §5.3, §6, §21 · Feature map §29, §40 · CLAUDE.md (Backend, Money, Background work) · Extends [ADR-014](ADR-014-central-settings.md), [ADR-015](ADR-015-feature-flags.md), [ADR-018](ADR-018-phone-oidc-and-modes.md), [ADR-020](ADR-020-rbac-and-impersonation.md)

---

## Context

PDD §6 fixes one resolver for every gated action in JEIGER:

```
flag → geo → mode → plan → role → quota
```

Five of its six steps existed before this prompt and **nothing called them in
order**. `FlagsService.allowsFeature` was built by P08, `GeoEligibilityRegistry`
by P13, `ModeEligibilityRegistry` by P11, `RbacService.allows` by P13; the
`Decision` type, the six deny reasons and the 53 feature keys were fixed by P03.
What was missing was steps 4 and 6 — the plans and the quotas — and the thing
that runs all six.

The design documents give the _lists_ and almost none of the numbers. `PLAN-1`
names fourteen plans in one sentence. Feature map §29 lists forty-odd
capabilities the matrix must cover and adds "quotas, weekly reset scheduler,
credit expiry". Neither states which plan grants which capability, nor a single
quota allowance, nor a price. PDD §5.2 abridges four tables to four lines.

Two properties shaped most of what follows. First, **an entitlement bug is
invisible in the direction that matters**: a matrix that grants slightly too
much looks exactly like one that grants the right amount, until somebody
notices Free accounts using a paid capability. Second, **step 6 has a side
effect** — it spends money's worth of allowance — so where it sits in the order,
and what happens when the request it gated then fails, are correctness questions
rather than tidiness ones.

---

## Decisions

### 1. The matrix ships **empty**, and that is the load-bearing decision

`PLAN_CATALOGUE` seeds the fourteen plans `PLAN-1` names. `entitlements` seeds
**zero rows**.

Feature map §29 is explicit about what the matrix must _cover_ and silent about
every cell in it. So the cells are administrator decisions written through the
plan builder — like `config` and `feature_flags` rows, and unlike `roles`, which
are upserted from a catalogue on every deploy because a role's permissions are a
statement about the code rather than about the business.

The consequence is deliberate and is asserted by a test: **on a freshly migrated
database every gated capability denies with reason `plan`.** That is the
reversible direction. The alternative — deriving six hundred cells from the
tier ordering the plan _names_ imply, and inventing a dozen quota numbers —
would ship answers to a product question as behaviour, in the one table nobody
re-reads once the product looks like it works.

Recorded as PRD §12 question 33.

### 2. Two audiences have a free tier and one does not

`PLAN-1` names a "Free" consumer plan and a "Free page" business plan. It names
no free organizer tier — the ladder starts at Starter — so an organizer with no
subscription resolves against **no plan at all**.

`plans.is_default` marks the tier every account of an audience holds without a
`user_subscriptions` row, with a partial unique index allowing exactly one per
audience. A column rather than a well-known slug, because "Free" is a name
product may change and a magic string in the resolver would not survive it; and
a column rather than a row per user, because a row per user for a plan nobody
bought is millions of rows encoding a constant.

The two free tiers seed `active` and the twelve paid tiers seed `draft`: a free
tier has no pricing decision standing between it and being live, and the
resolver only treats an `active` plan as an audience default.

Recorded as PRD §12 question 35.

### 3. A cell's shape is decided by its feature key, not stored beside it

`FEATURE_KEY_META[key].kind` already classifies every capability as `boolean`,
`limit` or `quota` (P03). `entitlementValueSchemaFor(key)` derives the schema
from it: `true` for a boolean key, `{limit}` for a limit key, `{limit, period}`
for a quota key.

So a weekly period cannot be written onto `event.create.date` and a bare `true`
cannot be written onto `events.per_month`. Both would otherwise be a row the
resolver has to interpret at request time, which is where a plan-builder typo
becomes a 500 on a payment endpoint. The pairing is validated on write **and
re-validated on read**, because a row an older deployment wrote is a contract
between two versions of this codebase; a row that no longer parses is logged and
skipped, which means the capability is _not granted by that plan_ — never
granted, and never a failed request.

### 4. The union is OR, max and unlimited-wins — never a sum

PDD §5.3: "effective entitlements = union of active plans + add-ons".
`mergeEntitlementValues` is that union as a pure, total, associative function:
booleans OR, numbers take the maximum, and `null` — which means unlimited —
beats every number.

Never a sum. An allowance is a ceiling the product chose per tier, and adding
two would make holding a lapsed annual plan alongside a monthly one quietly
double it. Two quota grants with different periods take the **shorter** period,
which refills sooner and is therefore the more generous at equal limits.

An **add-on is a plan the account holds**, so it merges through the same union
with no second code path. `plans.addons_json` is a merchandising relation —
which add-ons are offered alongside this plan — not a grant.

`null` rather than `-1` or `MAX_SAFE_INTEGER` for unlimited, because both of
those are numbers that survive arithmetic, and "unlimited minus one" is a bug
that only shows up on the tier that pays the most.

### 5. The cache holds the _matrix_, never a `Decision`

PDD §5.1 names the key: `entitlement_cache:{userId}`. What is cached is the
resolved union of plans, because that is exactly what a subscription change
invalidates — one `DEL` per account is a complete invalidation.

A `Decision` also depends on the caller's country, mode, roles and quota state,
so caching one would be an entry per (user, country, mode, …) shape: unbounded,
and impossible to invalidate precisely. The same reasoning ADR-015 gives for
caching a flag's _record_ rather than its evaluation.

`subscription.changed` drops the entry, so an upgrade takes effect on the next
request. The TTL — `entitlement.cache_ttl_seconds`, **capped at 60 by the key's
own schema** rather than only by its default — bounds how wrong the cache can be
when that message is lost. The cap is in the schema because a _matrix_ edit
publishes nothing: enumerating a popular plan's subscribers would be a Redis
`DEL` per account inside an admin request, so the TTL is the whole mechanism
there, and it must not be configurable into something that feels broken.

### 6. Quota state is Redis, and the period start is **in the key**

`quota:v1:{userId}:{featureKey}:{periodStart}`. A period rolling over is
therefore a key that does not exist yet.

This is the whole of feature map §29's "credit expiry": unused allowance does
not carry over because there is nothing to carry, and **no job has to run on
time** for an allowance to refill. It is also what makes the two `quota` jobs
bookkeeping rather than correctness — they maintain the durable `quotas` table
that feature map §40's console and a support agent read, and a worker outage
costs a stale admin screen rather than a wrong authorization decision.

`quota-reset` **deletes** expired rows rather than rolling `used` back to zero.
A row for a period the account has not touched is not information, and rolling
one forward would need the job to know each grant's cadence — which lives in the
plan, not in the row. `quota-reconcile` drains a Redis **dirty set** populated on
the increment that creates a period's counter, so the work is proportional to
usage rather than to a keyspace shared with sessions, queues and four other
caches.

Two operational values follow: `quota.reset_timezone` (UTC, region-scoped) is
the timezone boundaries are computed in — two replicas must agree to the second,
and the account's local midnight is not knowable without a profile read on every
gated action — and `quota.week_starts_on` (Monday, region-scoped), which ISO-8601
fixes and `locale.date_format` already follows. Recorded as PRD §12 question 34.

### 7. The order of the six steps is the contract

Cheapest-and-most-absolute first, and each step answers a question the next
would otherwise ask pointlessly:

| #   | Step    | Why here                                                                                                                                                                                          |
| --- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `flag`  | Does this exist in this build, for this caller? One Redis `MGET`, and nothing below matters if it does not.                                                                                       |
| 2   | `geo`   | Available here, and old enough? A jurisdictional refusal outranks a plan — selling somebody an upgrade a regulator forbids them to use is worse than not showing the button.                      |
| 3   | `mode`  | Before the plan, because "you have not enabled Date Mode" is not an upselling opportunity.                                                                                                        |
| 4   | `plan`  | The first step a user can change by paying, and therefore the first that produces an `upgradePath`.                                                                                               |
| 5   | `role`  | _After_ the plan: the plan belongs to the business and the role to the person, so "your business needs the Ads plan" is more useful than "you lack a permission" for something nobody has bought. |
| 6   | `quota` | Last, because it is the only step with a **side effect**. Consuming an allowance for a request an earlier step was going to refuse would charge people for capabilities they never got.           |

Asserted as a property rather than as documentation: each of the six is made to
fail together with every step below it, and the test requires both that the
earlier reason wins and that no later step was consulted.

### 8. Every failure denies, uniformly

A throw anywhere in the pipeline is a refusal, attributed to the step that threw
and logged at `error`. There is one `stepOr` helper and every caller passes a
fallback that denies, so a later edit cannot accidentally introduce a step that
widens access when a store is unreachable.

`QuotaService.consume` **fails closed** and `QuotaService.peek` **fails open**,
which looks inconsistent and is not. A consume is the mutation's gate: a quota
that stops applying during a Redis blip is not a quota. A peek only decides what
a screen renders, and the mutation behind the button re-runs the whole pipeline
— so hiding every metered control during a cache blip would be a worse outage
than showing one that then says no.

The cache is the one place failing open is right: a failed cache read falls
through to PostgreSQL, which answers correctly, so there is nothing to protect by
refusing.

### 9. `@Requires()` attaches a guard **and** an interceptor

Step 6 must spend before the handler runs, or two concurrent requests on the
last remaining SuperSwipe both see one left and both proceed. So a handler that
throws has already been charged, and `EntitlementInterceptor` — attached by the
same decorator, never separately — releases the unit on the error path. A route
that had the guard without it would charge people for failed requests.

The interceptor also reports the remaining allowance as `X-Quota-*` headers, in
the shape `@nestjs/throttler` already uses, so a client updates "3 SuperSwipes
left" from the response it has rather than calling `/me/can` again.

The refusal **carries its reason** — `details: {reason, upgradePath?, resetsAt?}`
— which is the opposite of `RolesGuard`, whose refusal names nothing. The
difference is the audience: an admin route's refusal is a map of the internal
surface to somebody who should not have one, while a consumer's `plan` denial is
a thing the product wants to tell them.

### 10. `can()` peeks; `@Requires()` consumes

`GET /me/can` resolves a dozen capabilities to decide what a screen renders and
must not spend a SuperSwipe doing it. `canAll` does not take the consume option
at all, so this is a property of the method rather than of the call site.

The client SDK (`packages/contracts/src/entitlement-client.ts`) calls that
endpoint and reduces a `Decision` to `allow | upgrade | hide`: `plan` and `quota`
prompt, because the user can reach the capability by paying or by waiting;
`flag`, `geo`, `mode` and `role` hide, because no action by this user changes the
answer and a disabled button with no explanation advertises an unreleased
feature or names a country restriction. `mode` is on the hide side deliberately —
Date Mode is something the user _can_ turn on, but the control that turns it on
lives in settings, and a prompt on every dating surface would be the same nag
twenty times.

The SDK takes `fetch` as a parameter, so `@jeiger/contracts` still ships no HTTP
client. A transport failure hides rather than shows: the API re-runs the whole
pipeline on the mutation regardless, so an optimistic client can only produce a
button that 403s.

### 11. `EligibilityRegistriesModule` exists because `EntitlementModule` became dynamic

`EntitlementModule.forRoot({ processors })` is the `api-core` / `api-worker`
split PDD §16 requires, the same arrangement `IdentityModule` and
`NotificationModule` use. But `ConfigModule` imports the eligibility registries
_statically_ — `EligibilityHook` is a provider of that module — and importing a
dynamic module's bare class provides nothing. `notification-worker` loads
`ConfigModule` for `ConfigStore` and nothing else, so it would have failed to
start.

The registries therefore live in their own `@Global()`, static module,
depending on nothing. This is the second time that failure mode has been caught
by `composition-roots.test.ts`; the first was P12.

### 12. `permission.plan.read` and `permission.plan.edit` are new keys

Feature map §40's "Subscriptions → Plans / Entitlements / Quotas" console needed
permissions and the catalogue had none. Both are added to `PERMISSIONS` and
granted to Finance/Billing; `super_admin` and `readonly_auditor` pick them up by
derivation, which is the property ADR-020 §2 exists to provide.

Separate from `permission.finance.manage` even though one role holds both: a fee
schedule prices one transaction, while an entitlement cell decides who may reach
a capability at all, and a later prompt may well split the roles that hold them.

---

## Consequences

- **A fresh database grants nothing gated.** Every `@Requires()` route answers
  403 `{reason:'plan'}` until an administrator writes the matrix. Tests that need
  a grant seed their own cells; P28 onward will need a seeded matrix in staging
  before the consumer surfaces are usable.
- **`user_subscriptions` is written only from the admin console.** The lifecycle
  — renewals, cancellation reasons, upgrades, refunds, dunning — is `PLAN-3` and
  belongs to P26, which owns Stripe and the store webhooks. `ends_at` overrides
  `status` in the resolver, so a lifecycle job that fails to run cannot leave a
  cancelled subscription granting a capability.
- **A matrix edit takes up to sixty seconds to be felt** by existing
  subscribers. A subscription change is immediate.
- **`quotas` is proportional to usage, not to accounts.** A row exists only for
  a (account, capability) pair that has spent something this period, and is
  deleted when the period ends.
- **The `quota` queue has no consumer in `api-core`.** A deployment that runs
  `api-core` without `api-worker` refills allowances correctly and shows a stale
  quota screen.

## Open questions this leaves

- **Which plan grants which capability, and how many per period** (PRD §12 Q33).
  Every cell and every number is a product decision; the builder is ready for
  them.
- **Prices**, including the `geo_pricing` per market and the intro offers.
- **Whether an add-on should require its base plan.** Today every entitling
  subscription contributes to the union regardless. Nothing in the documents
  says otherwise, and the restriction is the harder one to reverse.
