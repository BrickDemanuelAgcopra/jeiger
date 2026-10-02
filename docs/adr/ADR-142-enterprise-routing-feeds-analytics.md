# ADR-142 — Enterprise lead routing, data feeds and multi-location figures

- **Status:** Accepted
- **Date:** 2026-10-01
- **Task:** P101b · TASK-101b
- **Refs:** PRD `ADS-3`, `ANA-1`, `INT-1` · feature map §27 row 1 ("multi-location analytics & surveys,
  lead routing, CRM/API, data feeds"; Super Admin "aggregation, routing engine, feed manager") ·
  PDD §4 (`business`, `notification`, `analytics`), §5.2, §21 · ADR-141 (organizations), ADR-120
  (outbound webhooks), ADR-115 (analytics facts), ADR-137 (a parent subject), ADR-099 (guest surveys) ·
  PRD §12 q964–q971

## Context

TASK-101a built enterprise organizations: a brand account over several listings ("locations"),
location groups, §38's ladder granted at either, and the import engine. §27 row 1 also names lead
routing, data feeds, a CRM/API half, and multi-location analytics and surveys. Its Super Admin column
names aggregation, a routing engine and a feed manager.

Four things already existed:

- **Leads arrive at a listing three ways.** A Request-a-Quote lead (`service_lead.updated`,
  `change: 'delivered'`). A message the AI receptionist took, which so far told the owner and announced
  nothing. A customer opening a conversation with the listing (`conversation.updated`,
  `change: 'created'`), which looked the same on the bus as a thread the platform opens about a lead.
- **Signed outbound webhooks (P91c)** for a business or the platform, with retries and a log.
- **`analytics_facts`** with a `business` subject, and ADR-137's way of adding a parent subject.
- **P85d's survey figures**, recomputed per venue on every read.

## Decision

### 1. Routing decides who handles a lead, never which listing has it

An organization saves one **rule set**: ordered rules and a **required fallback**
(`PUT /organizations/:id/lead-routing`, `@Requires('enterprise.routing')`, flag
`enterprise_lead_routing`, `permission.team.manage` at the organization).

- **A rule** is a conjunction of conditions from a closed vocabulary in contracts:
  - `location`;
  - `location_group`;
  - `category` — the lead's own category path;
  - `distance` — from the listing's pin to the customer's rounded point.

  It also has one action:
  - `member` — a named person;
  - `round_robin` — a list of people, taking turns;
  - `location_team` — the listing's inbox as before.

- **There is no postcode condition.** No lead stores a postcode (q965).
- **No action moves a lead to another listing** (q964). The customer chose the listing, and the
  thread, the quote and the figures are that listing's.

`routeLead` is pure:

- The first rule whose every condition matches **and** whose action has somebody eligible decides.
- Otherwise the fallback decides.
- If the fallback's own people cannot take the lead either, it ends at `location_team`.
- So every lead gets exactly one decision. Property tests check this, and that no earlier rule could
  have decided.
- **A dimension the lead cannot answer does not match.** A call has no category and no point, so a
  rule asking for either passes it on.

`LeadRoutingService.route`:

- runs in `api-worker` from `LeadRoutingListener`, where `modules/services` registers its facts;
- **routes nothing** unless all of these hold:
  - the listing is an active location of an active organization (so a location that left is never
    routed);
  - the organization has a rule set;
  - `can('enterprise.routing')` passes on the **founder's** plan (q971).
- reads the lead's facts from the owner through `LeadRoutingFactsRegistry`. `modules/services` may not
  be imported by `business`, which it depends on;
- asks `RbacService.can(person, permission.inbox.manage, listing)` for everybody the rule set names,
  **before** the lock;
- under the rule set's row lock: decides, inserts the route `ON CONFLICT (source, source_id) DO
NOTHING`, and moves a round-robin only when the row was inserted. **A lead is routed once.** A
  mutation check proved that the cursor must not move for a duplicate;
- tells the person picked (`business.lead_routed`) after the commit.

Saving checks that every location, group and person named is the organization's. A person must handle
leads at the organization or one of its groups (q967). They are asked again at the listing when a lead
arrives.

### 2. A data feed is a signed webhook owned by an organization

`webhook_endpoints` gains:

- an `organization` owner type;
- `organization_id`, paired with the owner type by CHECK.

`/organizations/:id/developer/webhooks` mirrors a listing's own webhook routes under
`permission.developer.manage` at the organization. Registering also asks `@Requires('enterprise.feeds')`
(flag `enterprise_data_feeds`).

At fan-out, `WebhookDeliveryService` asks `ORGANIZATION_LOCATIONS.activeOrganizationOf(businessId)` and
matches that organization's feeds beside the business's and the platform's endpoints. So:

- a location that left, or a suspended organization, is never fed;
- a listing that joins is fed from then on, never backfilled.

Each owner is matched on its own column, and lock keys name the type. So a business and an organization
whose ids coincide own nothing of each other (P100h's rule, tested).

Payloads stay a webhook's, ids and states only. A CRM fetches details with a location's API key. An
organization-owned API key is q968.

### 3. Organization figures are derived from the listings' facts, in one place

`ANALYTICS_SUBJECT_TYPES` gains `organization`, and every business metric lists it.

`AnalyticsParentSubjects.expand` runs before **every** bucket write:

- the nightly sources;
- the hourly event stream. The day's stream rows are summed from its hours, so they are not expanded
  twice.

It copies each business fact to the organization the listing belonged to during that bucket
(`organizationsOfBusinessesDuring`, from `organization_locations`' own `joined_at` and `ended_at`, the
`NETWORK_ANALYTICS` rule), then sums (`withParentSubjectFacts`).

This differs from ADR-137, where each source tags its own rows. ADR-137 counted **people** across
groups, which a sum would double count. Every business metric is a flow of acts at one listing, and a
listing is in one organization at a time (q957). The sum is therefore exact, a property test says so,
and a business metric added later rolls up without anybody editing a source. A failed membership read
fails that source's bucket, which then reads as stale, never as zero (q970).

`GET /organizations/:id/analytics` (+ `/export` behind `analytics.pro`) is the business dashboard for
the subject, under `permission.business.analytics` **at the organization**.

### 4. Survey figures across locations are P85d's, recomputed

`GET /organizations/:id/surveys/summary` (`permission.reservation.manage` at the organization) returns:

- each active location's figures under its market's template;
- every available location's answers under `organizationSurveyTemplate`: the aspects and NPS any market
  asks, and no custom questions, which differ per market.

A location whose market has surveys off is listed `available: false` and is not counted. There is no
cross-location paragraph (q969).

## Consequences

- **No setting routes a lead that the platform would not have shown to the listing anyway.** Routing
  adds an assignee and a notice; it changes nobody's access. A person named but no longer reaching the
  listing is skipped.
- **Turning `enterprise_lead_routing` off stops routing at once**, and leads reach the inbox team as
  they did before. Turning `enterprise_data_feeds` off stops new feeds and keeps existing ones (the
  `outbound_webhooks` posture).
- **An organization whose founder erased their account routes nothing**, because there is no plan to
  ask (q971).
- `conversation.updated` gains `subjectType`, and the receptionist publishes
  `receptionist.message_taken`. Both are additive. An envelope from before this change (no
  `subjectType`) is not guessed at.
- **Deferred:**
  - TASK-101c: enterprise ads.
  - TASK-101d: offline attribution.
  - TASK-101h (split from 101e, q1000): the dashboard screens for routing, feeds, analytics and
    surveys — **built**: `/o/:id/{routing,feeds,analytics,surveys}`, the feeds drawn by the listing's
    webhook views over a second owner (q1005, q1006).
  - TASK-101f: the consoles over `/admin/organizations/:id/lead-routing`, `…/lead-routes` and
    `/admin/integrations/webhooks?ownerType=organization`.

## References

- Implementation:
  - `packages/contracts/src/organization-routing.ts`;
  - `packages/contracts/src/analytics.ts` (`withParentSubjectFacts`);
  - `packages/contracts/src/guest-surveys.ts` (`organizationSurveyTemplate`);
  - `apps/api/src/modules/business/organizations/routing/`;
  - `apps/api/src/modules/business/organizations/organization-locations.{port,provider}.ts`;
  - `apps/api/src/modules/notification/webhooks/organization-webhooks.controller.ts`;
  - `apps/api/src/modules/analytics/sources/parent-subjects.service.ts`;
  - `apps/api/src/modules/restaurant/surveys/organization-surveys.service.ts`;
  - `apps/api/src/migrations/1789010000000-EnterpriseRoutingAndFeeds.ts`.
- Tests:
  - `apps/api/test/modules/business/lead-routing.test.ts` (the acceptance);
  - `packages/contracts/test/organization-routing.test.ts`;
  - `apps/api/test/modules/notification/webhooks.test.ts`;
  - `apps/api/test/integration/{organizations,webhooks,analytics}.integration.test.ts`.
