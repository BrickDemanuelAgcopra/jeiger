# ADR-138 — A Pro Network's API applications and keys

- **Status:** Accepted
- **Date:** 2026-09-30
- **Task:** P100h · TASK-100h
- **Refs:** PRD `NET-1`, `MON-2`, `MON-3`, `INT-1` · feature map §27 row 2 ("API"), §29, §36 row 2, §39 · PDD §4
  (`monetization`, `group`), §6 · ADR-118 (the public API), ADR-119 (its billing), ADR-135 (Pro Networks),
  ADR-136 (network sponsors, q917) · PRD §12 q543, q746, q760, q917, q922–q924

## Context

§27 row 2 gives a Pro Network an "API". ADR-118 and ADR-119 built the public API for a **business listing**,
and every owner-shaped question in it named a business: `api.access` was asked of the listing owner's
`business` plan (with the listing's categories and country), the payer was the business's billing member
(`permission.billing.manage`), and invoices, usage alerts, abuse detections and the leads resource all keyed
on `business_id`. A network has no listing, no country, no billing permission, and its founder holds no
`business` audience (q543). TASK-100c split the work here with three questions first (q922): whose plan sells a
network `api.access`, who pays its invoices, and what a network key may read.

## Decision

### 1. An application has one of two owners, and every owner-keyed row says which

`api_applications`, `api_billing_accounts`, `api_invoices` and `api_abuse_detections` keep `business_id` and gain
`network_id`; each row names **exactly one** (`num_nonnulls(business_id, network_id) = 1`, one CHECK per table;
migration `1789009700000-NetworkApiOwners`). There is no `owner_type` column — it would be a third fact to keep in
step with the two ids. `api_billing_accounts` was keyed by `business_id`, so it gains a surrogate `id` and one
`UNIQUE` per owner (a plain `UNIQUE`, so the previous release's `ON CONFLICT (business_id)` still finds its
arbiter). The wire carries `ownerType` with both ids (`API_OWNER_TYPES`).

Inside the module the services take an `ApiOwner` (`{ type, id }`), and `public-api.owner.ts` is the only code
that reads the column pair. A store matches an owner as `business_id = $1 OR network_id = $2` with one of the two
null, so a network and a business whose ids happened to be equal still own nothing of each other. Locks and cache
keys name the type (`api-applications:network:<id>`, `api:access:network:<id>`).

### 2. Whose plan sells it: the network founder's organizer plan

`api.access` gains the `organizer` audience. A network's access is asked of its **founder**
(`networks.owner_user_id`) with `audience: 'organizer'` named explicitly — the arrangement q917 made for its
sponsors — and `consume: false`, as a business's is (q746). Only an **approved** network may hold or use
credentials; a pending, suspended or unknown network, or one whose founder's account was erased, is `plan`.
A network has no country, so no `geo` step narrows it and its overage resolves to the global `fee_schedule`
rows. The group module answers the network's state, name and founder through a new port,
`NETWORK_API_OWNERS.describe(ids)`; the public API reads no `networks` row.

### 3. Who manages and who pays: a Network Admin

`/networks/:networkId/developer/*` (`NetworkDeveloperController`, `NetworkDeveloperBillingController`) mirrors the
business portal route for route under **`permission.network.manage` at the network** — the Network Admin's
permission and every other network write's. There is no network-scoped developer or billing permission, and a
member group's organizers never reach up (ADR-135). The billing member is whichever Network Admin chooses to pay
(`PUT …/developer/billing`, asked again by the service). So the plan holder (the founder) and the payer may be
different people (q924). Usage alerts and failed-payment notices use the same two templates with the network's
name in `businessName`. A network's charge reaches commerce with `businessId: null` (`ApiChargeRequest` widened;
`PlatformChargeService` already accepted it) and `network_id` in its ledger metadata. A sale must carry a region
(P92a's attribution rule), and a network has none, so `ApiBillingService` attributes a charge that arrives with
`region: null` to the **payer's billing country** — the profile commerce created when the card was saved, and
the country that person is billed in anyway. A payer with no country leaves the gap the ledger already counts
rather than an invented region. The all-migrations suite found this: `expectEveryTransactionAttributed` failed
on the first network charge.
`public_api.applications_max_per_business` caps a network too: one cap per owner.

### 4. What a network key reads: the public resources, never leads

`apiScopesForOwner('network')` is every scope but `leads:read`. A lead is "the calling application's own
business's" (§36 row 2), and a network has no listing for one to be about. The rule is applied three times:

- at the credential write (`invalid`, `not_for_owner`, before the tier is asked);
- at the gateway, which narrows a credential's scopes to the owner's as it already narrows them to the tier's;
- in `PublicResourcesService`, which refuses a leads read for a caller with no business without asking the port.

The tier's OpenAPI document for a network caller omits leads. A network key reads places, events and products
exactly as a business key on the same tier does — public records. It gains no private reach into its own
groups' events or members (q922's still-open part).

### 5. Abuse: recorded, not filed

The detectors run over a network's application unchanged and record the finding with its `network_id`. It is
**not filed** with Trust & Safety: `CaseEntityType` has no `network`, and filing against the founder (a person)
or a member group would put somebody else on trial. The finding stays in `/admin/api/detections` with
`case_id NULL`, where an administrator can suspend the application (q923).

## Consequences

- A business key behaves exactly as before. Its rows carry `network_id NULL`, its access, payer, invoices,
  alerts, leads and filed cases are unchanged, and the eleven existing public-API suites assert the same things
  about it.
- Adding a third owner is a column, a CHECK, a branch in `ApiAccessService` and `ownerOf`, and a scope rule.
- The founder's plan lapsing stops the network's keys within a minute (the access cache). A Network Admin can
  still pay the last month, because paying is never gated.
- The admin console lists an application's owner as "Business …" or "Network …". The network's portal screens
  (TASK-100i) are the listing's portal over a `DeveloperOwner`: the same applications, plans and billing views at
  `/n/:networkId/developer`, every tab under `permission.network.manage`, no Webhooks tab, and no `leads:read`
  offered (PRD §12 q940, q942).

## References

`packages/contracts/src/{public-api,feature-keys}.ts` · `apps/api/src/migrations/1789009700000-NetworkApiOwners.ts` ·
`apps/api/src/modules/monetization/public-api/{public-api.owner.ts, access/, controllers/network-developer*.ts}` ·
`apps/api/src/modules/group/networks/network-api-owners.{port,provider}.ts` ·
`apps/api/test/modules/monetization/public-api/network-api-keys.test.ts` ·
`apps/api/test/integration/public-api-billing.integration.test.ts` ·
`apps/api/src/modules/commerce/api-billing/api-billing.service.ts` (the region fallback)
