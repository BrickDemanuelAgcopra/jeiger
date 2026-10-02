# ADR-145 — Enterprise audiences, retargeting and the creative engine

- **Status:** Accepted
- **Date:** 2026-10-01
- **Task:** P101g · TASK-101g
- **Refs:** PRD `ADS-3` · feature map §26 row 4 ("Audiences, retargeting, co-branded, dynamic content
  ads"; Super Admin "audience rules, creative engine") · PDD §4 (`ads`), §5.2, §21 · ADR-140 (segments),
  ADR-143 (enterprise ads), ADR-144 (offline attribution) · PRD §12 q990–q999

## Context

P101c built an organization's `enterprise` campaigns, and split audiences, retargeting and the
creative engine off as this task (q981). No document says what an audience is made of, how
retargeting may remember anybody, or what co-branded and dynamic creatives are on JEIGER. Two
earlier decisions constrain the answer: a saved rule over people other modules own is a closed
vocabulary answered by those owners (P100e, ADR-140), and nothing about where anybody was is kept
(P70, the viewer-key salt of P79).

## Decision

### 1. An audience is a rule about one viewer, asked at the serve

`ad_audiences` holds an organization's name and rules; no column holds a member. The vocabulary is
closed (`AD_AUDIENCE_RULES`, q990): `retargeting` (`ads`), `followers` (`social`), `reviewers`
(`content`), `diners` (`restaurant`), `service_customers` (`services`) — first-party facts about the
organization's **own locations**, as named by the rule and still its locations at the serve. Each
owner registers a resolver into `AudienceRuleRegistry` (exported by the `@Global()` `AdsModule`,
injected `@Optional()` because the indexer composes `social` and `content` without `ads`).

Unlike a segment, an audience is never enumerated: the serve asks "does **this** viewer match?",
once per audience per serve, and nothing else. There is no count and no list. The registry, not each
owner, enforces two rules: a personal rule is never asked about a signed-out visitor (q991), and a
rule whose named locations have all left matches nobody without being asked. Rules are ANDed, the
first "no" stops the evaluation (q993), and a resolver that throws is a "no" — serving fails toward
showing less, the opposite of a segment's send.

A campaign names an audience with `ad_campaigns.audience_id` (an `enterprise` campaign only, by
CHECK). The audience is share-locked in the campaign's transaction, and an audience is deleted only
while no unfinished campaign names it, so the `ON DELETE SET NULL` only ever detaches a finished one.

### 2. Retargeting is Redis only, salted, and forgets on its own

An organization's `seen` and `clicked` lists are sorted sets of `SHA-256(organization salt ‖ viewer
key)` scored by the instant (q992). The viewer key is the frequency cap's: an account, or a visitor's
per-day salted hash. The organization's salt is Redis-only and expires with its lists; every write
trims older members, and the lists' TTL is `ads.audiences.retargetingDays`. A serve remembers `seen`
for an organization's unit while `ads_audiences` is on, and records that on the impression so a
valid click adds `clicked` without asking again. Erasure finds every organization's salt by `SCAN`
and removes the account.

### 3. Variants are reviewed one by one and rotated with the campaign's own creative

`ad_creative_variants` holds further creatives on an `enterprise` campaign, each with its own
machine (`AD_CREATIVE_VARIANT_TRANSITIONS`): the organization drafts, edits (back to draft, clearing
every decision) and submits; a **co-branded** variant goes to its partner listing first, whose
marketing member approves, declines or later withdraws consent (q998); review (an administrator, or
`auto` review mode) approves or rejects every variant. Only `approved` rows reach the candidate
cache. A serve rotates the campaign's own creative and its approved variants evenly (q994); a
**dynamic** variant is filled per drawn location from its listing (`{{location.name}}`,
`{{location.city}}`) and left out where a field is missing. The unit carries `coBrand`; a search or
masonry card carries the creative on its `ad` (q996). **Drawn (TASK-101n):** the search result shows the
creative's headline and body in place of the snippet, the masonry card its headline under the product, and
every surface a co-branded partner as "With <partner>" — through one reading, `adCardPromotionOf`.
**Partner logo and who a partner is (TASK-101o, q998):** beside the name, the partner listing's logo while
its own plan carries `branding` (`BUSINESS_BRANDING`, the listing page's rule), resolved to one small
signed rendition per serve and never drawn when sensitive. A brand partners through one of its locations;
its organization-level marketing members answer in that location's queue and are notified there.

## Consequences

- Nothing serves or remembers on a fresh install: both flags are seeded off, and an audience or a
  variant exists only once an organization with an accepted contract writes one.
- The previous release ignores `audience_id` and serves such a campaign to everybody. A rollback
  therefore widens targeted campaigns until the roll forward; it never charges anybody differently
  (the line's price and cap are unchanged). Variants are invisible to it.
- Each targeted serve asks up to five owners one indexed question each, once per audience. There is
  no membership cache by design; if a placement's latency suffers, the cache would have to be
  per-viewer and short-lived, which is a membership store — a decision for PRD §12, not an
  optimisation.
- The masonry had been dropping every organization's Spotlight; it now draws one (q999).
- The organization's screens are TASK-101l's (q1000, q1008; built: `/o/:id/ads/audiences`, a campaign's creatives, `/b/:id/ads/co-branding`, q1012); the console's (audience rules, the review queue)
  TASK-101j's (q1003; built: `/advertising/audiences`, q1010).
