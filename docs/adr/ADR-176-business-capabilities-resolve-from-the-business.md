# ADR-176 — Business capabilities resolve from the business acted on, not from the caller's account type

- **Status:** Proposed (design for the prod operator's review; no code until it is approved)
- **Date:** 2026-10-28
- **Task:** TASK-198b
- **Refs:** PRD §12 q543, q868, q1306 (Option A) · PDD §6 · ADR-130 §2 (the owner's plan asked at every setup
  act) · `apps/api/src/modules/entitlement/can/{entitlement-context.ts, requires.guard.ts,
entitlement-resolver.service.ts}` · `apps/api/src/modules/business/category-context.guard.ts` ·
  `apps/api/src/modules/entitlement/matrix/{entitlement-matrix.service.ts, entitlement-cache.ts}` ·
  `apps/api/src/modules/entitlement/quota/quota.service.ts`

## Context

PRD §12 q1306 (owner, 2026-10-26) settled the direction: **one JEIGER account per person**, and a person
becomes a business by adding or claiming a listing. The merchant role belongs to the business, not to the
account. Two open questions describe what is still wrong in `can()`:

- **q543.** Step 4 (plan) resolves `matrix.resolveKey(context.userId, context.audience, key)`, with
  `audience = user.userType` (`entitlement-context.ts:88-89`). Registration writes `consumer`, and nothing in
  `apps/api` promotes it. So a listing owner's plan set is the **consumer** default plan plus their
  subscriptions. `activePlanIds` takes every subscription the user holds, whatever its audience
  (`entitlement-matrix.service.ts:272-295`), so a **bought** business plan does count. The **business default
  plan** never does, and the upgrade path is computed for the consumer audience. The e2e works round this by
  promoting the owner by hand (`allowReservations`).
- **q868.** `RequiresGuard` builds its context from `request.user` alone (`requires.guard.ts:156`). A host on a
  restaurant's floor is asked whether **their own** plans include `reservations`, `kiosk` or
  `guest_manager`, while the owner is the one who bought them.

### The services already answer the question this way

The route gate is the odd one out. Nine services resolve business capabilities against **the subject's owner,
with audience `business`**, never the caller. Every one passes `consume: false`.

| Service                                         | Keys                                            | Holder                        |
| ----------------------------------------------- | ----------------------------------------------- | ----------------------------- |
| `RestaurantCapabilities.allows` (:98-124)       | reservations, kiosk, guest_manager, menu_vision | `businesses.owner_user_id`    |
| `ServiceTargetsService.raqAllowed` (:123-146)   | raq                                             | `businesses.owner_user_id`    |
| `ReceptionistAccess.allows` (:45-91)            | receptionist                                    | `businesses.owner_user_id`    |
| `ApiAccessService.decideForBusiness` (:110-123) | api.access                                      | `businesses.owner_user_id`    |
| `PageUpgradesService.contextFor` (:115-138)     | branding, highlights, portfolio                 | `businesses.owner_user_id`    |
| `LeadRoutingService.entitled` (:298-323)        | enterprise.routing                              | `organizations.owner_user_id` |
| `EnterpriseServingService.entitled` (:184-200)  | enterprise.ads                                  | `organizations.owner_user_id` |
| `GroupUpgradesService.allows` (:104-108)        | branding, sponsors (organizer)                  | the group's organizer         |

So on today's code, for the same act, **the service can say yes while `@Requires` on its route says
`plan`**. That is the "the Reservations console saved nothing" of q543.

### Where the route gate sits

There are 68 `@Requires` usages naming a key whose audience includes `business`.

- **37 sit on `businesses/:businessId/…` routes whose controller already has `@WithBusinessCategoryContext()`.**
  That is the class-level guard which runs before the route-level `RequiresGuard` and writes
  `request.categoryIds`.
- **11 sit on `businesses/:businessId/…` routes without it**, in five controllers: `BusinessAdsController`,
  `BusinessNetworkReachController`, `BusinessEmailAdsController`, `BusinessAnalyticsController` (business
  export) and `BusinessCertificationsController`.
- **15 sit on `organizations/:organizationId/…`**, plus one on `POST organizations`.
- **4 sit on `groups/…` / `networks/…`** (organizer audience).

No business key consumes a quota today. The only quota-kind business key is `api.access`, which has no
`@Requires` and is only asked with `consume: false`.

## Decision

### 1. `can()` learns a **plan holder**: whose plans steps 4 and 6 read

`EntitlementContext` gains one field, `planHolder?: { userId: string | null }`. It is written **only by the
server**, by the module that owns the subject, after looking it up: the same rule as `categoryIds` and
`geo`. It is never a query parameter.

- **Absent:** the request is not about a business. Steps 4 and 6 read the caller, exactly as today.
- **`{ userId: <owner> }`:** for a key whose catalogue audience includes `business`, steps 4 and 6 resolve
  `(owner, 'business')`. The business default plan applies, the owner's bought plans apply, and the upgrade
  path is a business plan.
- **`{ userId: null }`** (an unclaimed or ownerless listing): a business-audience key is refused at `plan`,
  as `RestaurantCapabilities.allows` already refuses `facts.ownerUserId === null`.
- **A key whose audience does not include `business`** keeps resolving against the caller, even on a
  business route. A consumer key never reads a shop's plans.

Steps 1–3 are unchanged:

- Step 1 (flag) is targeted at the caller, as it always was.
- Step 2 (geo) uses the request's country.
- Step 3 (mode) uses the subject's `categoryIds`.

**Step 5 (role) stays the caller's roles.** Who may act on a business is `RolesGuard`'s scoped check
(`@RequiresPermission(…, { scopeParam: 'businessId' })`, `user_roles.scope_id`). That check is unchanged and
still runs first. The plan holder answers _what the business bought_; the scoped role answers _whether this
person may act for it_. Moving step 5 to the owner would let any authenticated caller borrow the owner's
roles.

### 2. Who writes it

- **`BusinessCategoryContextGuard` becomes the business subject guard.** It writes `request.categoryIds`
  (unchanged) and `request.planHolder = { userId: businesses.owner_user_id }`. Both come from one store read
  (`subjectOf(businessId)`), not two queries per gated write.
  - The failure posture is the guard's own (header of `category-context.guard.ts`). A listing it cannot find
    gives `{ userId: null }` and empty categories. A database it cannot reach leaves both absent, which
    denies a business key at `plan` because the caller's consumer plans hold none of them.
  - The decorator keeps its name, `@WithBusinessCategoryContext()`, so the 37 attachments do not change. Its
    doc comment says what it now writes.
- **The five `:businessId` controllers that lack it get it:** ads, network reach, email ads, the business
  analytics export, certifications.
- **An organization subject guard** (`@WithOrganizationContext()`, in `business/organizations`) does the same
  from `organizations.owner_user_id` for the `organizations/:organizationId/…` controllers. `POST
organizations` has no subject yet and keeps the caller. Creating an organization is the caller's own
  purchase.
- **Groups and networks (organizer audience) are out of scope.** Their service-side check
  (`GroupUpgradesService`) already resolves the organizer. Bringing their four route gates into line is a
  separate task with its own question: an organizer holder, not a business one.

### 3. `GET /me/can` takes the same subject

The dashboards gate their UI with the client SDK, so the SDK must get the route's answer. `GET /me/can` gains
an optional `businessId`.

- The server first checks that the caller holds a role scoped to that business, using the same
  `RbacService.can(userId, permission, businessId)` the team routes use. Then it writes the plan holder
  through the same subject read.
- Without that role, the parameter is ignored and the answer is the caller's own. One business's purchases
  are not readable by naming its id.

### 4. What does not change

- **`users.user_type` keeps its meaning:** the account's own audience, for its own default plan (consumer,
  or organizer by invitation). Nothing promotes an account to `business`, and nothing needs to; q543's
  "promote on claim" option is not taken. The e2e's hand promotion (`allowReservations`) is removed in the
  implementing PR, and the specs pass without it. That is the acceptance.
- **The matrix cache key stays `entitlement:{userId}`.** An entry already records the audience it was
  resolved for, and a different audience is a miss (`decodeMatrixEntry`, `entitlement-cache.ts:81`).
  - So an owner who uses the consumer site and the dashboard alternately costs a refill (two queries) per
    switch. It never returns a wrong answer.
  - Plan-change invalidation already deletes the holder's key, because the holder is the subscriber.
  - Keying by `(userId, audience)` would remove the refills, but it changes invalidation across a rolling
    deploy (see §5), so it is left out.
- **Quotas stay keyed by user id.** The holder's id is used in step 6, but no business key consumes a quota
  today, so no counter moves. Whether `api.access` should count per business or per owner is Open question 2.

### 5. Rollout, migration and backward compatibility

**No migration.** No column, no table, no backfill, no new cache key format. The change is:

- request-scoped code: the guards, the context, the resolver's step 4/6 holder choice;
- one optional query parameter;
- one flag row, added through `db:seed` (not a migration).

**Behind a flag, default off: `business_plan_holder`.** The resolver reads it once per decision. Off means
today's behaviour, byte for byte (the holder is ignored). It ships off and is turned on on staging, then
prod, by the operator's DRAFT block, with an instant way back that needs no deploy.

**Backward-compatible with the release before it (ADR-046: `helm rollback` runs no migration):**

- **Mixed pods during a rolling deploy.** With the flag off, N and N-1 answer identically. With it on, N
  grants a staff member or a consumer-typed owner what N-1 refuses at `plan`. The difference only ever runs
  toward the answer the service layer already gives on N-1, so no act becomes possible on N that N-1's
  services forbid.
- **Cache entries.** N writes `{ audience: 'business', matrix }` under the owner's key; N-1 reading it with
  `consumer` sees a mismatch and refills. N-1's entries read on N behave the same way. The entry format is
  unchanged, so neither release can misread the other's entry as a grant.
- **Rollback.** `helm rollback` restores the caller-based gate. Nothing was written in a shape N-1 cannot
  read, and the flag row is ignored by N-1, which never reads it.
- **Quotas.** Unchanged, because no business key consumes one.

### 6. Tests (the implementing PR's acceptance)

- **Unit, resolver:**
  - holder absent → caller;
  - holder present with a business key → `(owner, business)`, and the upgrade path is a business plan;
  - a consumer key on a business route → caller;
  - `{ userId: null }` → `plan`;
  - flag off → caller in every case;
  - step 5 reads the caller's roles in every case.
- **Unit, guards:** one store read; a missing listing → `{ userId: null }` + `[]`; a store error → both
  absent; a second attachment is a no-op. The organization guard is tested the same way.
- **Unit, `/me/can`:** `businessId` honoured for a scoped member and ignored otherwise.
- **e2e (business):**
  - the reservations and guest-manager specs run **without** `allowReservations`: a consumer-typed owner
    saves settings;
  - a host holding a scoped role and no plan of their own passes the route gate;
  - a signed-in stranger is refused by `RolesGuard` before `can()`;
  - with the flag off, the old refusal (`plan`) returns.

## Consequences

- The route gate and the service checks finally agree. q543 and q868 close.
- The business default plan (the Free tier for businesses) reaches every owner.
- An upgrade prompt on the dashboard offers a business plan, not a consumer one.
- 16 more controllers carry a subject guard (5 business, 11 organization). Each gated write on them does one
  indexed read by primary key it did not do before. The 37 that already had the guard keep one read
  (categories and owner together).

## Open questions (for the prod operator)

1. **The flag.** Recommended: ship behind `business_plan_holder`, default off. The alternative is to ship
   it on, since it only widens toward the services' answer.
2. **`api.access` quota.** When it gets a `@Requires`, should it count per owner (today's key, `quota:v1:{userId}:…`)
   or per business (a new key shape, so a migration-free dual-read window)? Not needed for this task.
3. **Groups and networks.** Bring their four organizer route gates in line in a follow-up task?
4. **The cache refill** for owners who switch surfaces: accept it (recommended), or key the matrix by
   `(userId, audience)` in a later release with dual invalidation for one release?
