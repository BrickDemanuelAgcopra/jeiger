# ADR-040 — The Business / Organizer dashboard

**Status:** Accepted · P33 · TASK-033 · 2026-09-12
**Requirements:** `BIZ-1`, `BIZ-2`, `BIZ-3`, `BIZ-4`, `CFG-2`, `INB-1`, `PLAN-1`, `PLAN-3`, `PAY-1`, `AUTH-4`
**Feature map:** §7, §8, §9, §16, §17, §24, §28, §29, §38
**Supersedes:** nothing. **Builds on:** ADR-035 (the web shell), ADR-038 (permission-derived UI), ADR-039 (catalogue-driven navigation)

---

## Context

`apps/business` had been the TASK-001 placeholder since the repository was
created: one file exporting a package name. Everything the dashboard needed on
the server already existed — `modules/business`, `modules/social/inbox`,
`modules/content`, `modules/commerce`, `modules/identity/mfa` — and nothing
drove it.

The decisions below are the ones that were not obvious, each with what was
rejected and why.

---

## 1. The dashboard is scoped by URL, not by a "current business" cookie

Every screen is `/b/:businessId/…`, and the location switcher is a `<select>`
that navigates, preserving the section it was on.

A cookie was the obvious alternative and is worse in a specific way: it makes
`/products` mean different things in two tabs. A chain's owner comparing two
branches' prices has two tabs open by definition, and the failure mode is
editing the wrong branch. A URL also means a bookmark is one listing, a link
pasted to a colleague opens what the sender saw, and the browser's back button
means what it says.

The cost is that every page re-reads the membership. That is a `cache()`d call
per request, answered from a 60-second Redis cache at the API.

## 2. Every control is drawn from a permission, resolved **at that listing**

`GET /me/roles` deliberately flattens scope — `permissionsForGrants` has already
applied each grant's own scope by the time it returns, because the question it
answers is "what may this account do at all". That is right for a console whose
every screen is platform-wide and wrong for a dashboard whose first question is
*which listing*: a Manager at three locations and a Billing Only member at a
fourth get one undifferentiated permission list.

So `GET /me/businesses` is new. It resolves permissions per listing, derived
from the role catalogue (so a permission added to a role tomorrow appears with
no migration) with each grant's per-module narrowing applied.

`src/lib/nav.ts` keys every section on a `PermissionKey`, and `visibleNodes`
filters by that list. **No code anywhere names a business role.** That is what
makes the acceptance criterion — a Billing Only role cannot edit the listing —
true by construction rather than by a special case, and
`test/unit/nav.test.ts` asserts it against the catalogue for all eight roles
rather than for the one the browser spec exercises.

Hiding a link is presentation. Every Server Action re-reads the membership
before it writes, and the API re-asks `RbacService.can(userId, permission,
businessId)` on the call after that.

## 3. Business-team writes land in `admin_audit`

The prompt asks for a "business activity log" and the documents never say what
one contains. The choice was a second append-only table or the existing one.

The existing one, because a second table would mean "who changed this listing?"
has two answers that can disagree — the one property an audit log exists to rule
out. It was also already happening: `POST /businesses/:id/team` grants a role
through `RbacService.assign`, which has recorded the grant with the team manager
as its actor since P13.

Making that deliberate meant the owner-side writes had to start recording too.
Before `TASK-033` only admin paths called `AuditService.record`, so a business
reading its own activity log would have seen a moderator's decisions and none of
its own work. Listing, categories, attributes, highlights, venue and the four
product verbs now record **inside the transaction that makes the change**, and
`updateAsAdmin`'s separate record — which could commit while its change rolled
back — is gone.

`GET /businesses/:id/activity` is the scoped read: `AuditQuery` gains
`entityRefs`, a list of `(entity_type, entity_id)` pairs assembled from the
listing and its children. An **empty list answers nothing** rather than dropping
the filter, because dropping it would hand one shop the platform's whole audit
log.

## 4. A reopen request is a timestamp, not a sixth closure status

Feature map §7 gives the business "request closure/**reopen**"; P19 built only
the operator's half. Adding `reopen_requested` to `CLOSURE_REQUEST_STATUSES` was
rejected: the hours engine reads `approved` as "this listing is shut right now",
so moving a closure out of it would reopen the shop the moment somebody filled
in a form — the same mistake as accepting a `name` in `PATCH /businesses/:id`.

`reopen_requested_at` records the ask beside the status, guarded by
`CHECK (reopen_requested_at IS NULL OR status = 'approved')`, and
`decideClosure('reopened')` stays the only thing that reopens a listing.

## 5. `GET /plans` is public, and publishes a price list rather than a matrix

Every read of `plans` was behind `permission.plan.read`, which is correct for a
plan *builder* and stops being correct the moment a dashboard has to draw a
subscribe button. A price list is the most public thing a subscription business
has. What the route withholds is what an administrator decides in private:
store product ids, eligibility lists, geo pricing, tax, who last edited it — and
`status`, so only `active` plans are on sale.

The entitlement matrix is absent. Forty capabilities per plan rendered as a
comparison table is a pricing-page problem; `can()` already answers "may I do
this" for the plan somebody is on, which is what a dashboard gates on.

## 6. The Stripe CSP widening is conditional

`PAY-1`'s web half is Stripe Elements, which needs exactly three origins:
`js.stripe.com` in `script-src`, `js.stripe.com` and `hooks.stripe.com` in
`frame-src`, `api.stripe.com` in `connect-src`. They are in the policy **only
when the deployment has a publishable key**, because a policy that named them
anyway would be three origins allowed for a card form that is not rendered.
`img-src` is untouched: Stripe's assets come from inside its own frame, and
widening `img-src` for a third party is how a pixel ends up somewhere nobody
meant.

The card never exists in this app. `confirmSetup` exchanges it with Stripe
inside an iframe this origin cannot read, and `POST /me/billing/payment-methods/sync`
makes the API go and *look* rather than believe a body describing a card.

## 7. The venue screen has no client-side gate

`GET /me/can` **cannot answer `venue.book`**: PDD §6 step 3 asks the category
registry whether a business of this kind may be a venue, and the hook needs
`categoryIds`, which `BusinessCategoryContextGuard` puts on the *write* request
and nowhere else. A `<Gate>` there would resolve `mode` for every listing the
moment any eligibility rule exists and hide the form from businesses entitled to
it. The first draft did exactly that and the browser spec caught it.

The form is always drawn; the three refusals — permission, category, plan —
arrive from the action, where they can be told apart.

## 8. The dashboard is localised and the console is not

`next-intl` with English and Spanish, the cookie-based "without i18n routing"
setup `apps/web` uses. A business owner is a customer, and feature map §35 puts
localisation on the customer-facing surfaces. `apps/admin` deliberately has
none: a translated audit screenshot is ambiguous about what the operator saw.

---

## Consequences

- **Seven API additions**, each argued in its own header:
  `GET /me/businesses`, `GET /businesses/:id/activity`,
  `GET|PUT|DELETE /businesses/:id/service-area`,
  `POST /businesses/:id/closures/:id/reopen-request` (plus a migration),
  `GET /me/billing/invoices`, `GET /plans`, and the owner-side audit records.
- **`packages/config` gains `businessEnvSchema`** — `webEnvSchema` plus an
  optional `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY`, kept out of `nextPublicEnv`
  because an unused-but-required variable is how a wrong one survives.
- **Every deployable PDD §16 names is now buildable.** `web-business` was the
  last `buildable: false` row in `infra/docker/images.json`.

### Four defects this task found

1. **`apps/web`'s add-a-business form had never worked.** It sent
   `address.city` where the contract says `locality`, and
   `BusinessSubmissionPayloadSchema` is `.strict()` — every submission had been
   refused since P29. Found because the dashboard went through the same union.
2. **`Number('') === 0`**, so a latitude typed with the longitude left blank
   became `(51.5, 0)` — finite, plausible and exactly the Null Island value
   `validateBusinessCoordinates` exists to refuse. Found by a unit test written
   before the code was run.
3. **`z.record` with an enum key is exhaustive in zod 4**, so the venue
   availability schema demanded all seven weekdays and refused a venue open on
   Friday evenings alone. `WeeklyHoursSchema` uses `partialRecord` for exactly
   this reason. Found by the browser spec.
4. **Nest answers a handler returning `null` with an empty body**, which
   `readJson` turns into `undefined` — so `area === null` was false while
   `area.locationId` threw, on the listing screen of any business with no
   service area. Found by the accessibility sweep.

### Known limits

PRD §12 questions 153–163 carry them. The ones worth naming here: the map pin
is two number fields; a team member is added by account id because there is no
invitation flow; the holiday-template picker is read-only because no route lists
the templates; a `notFound()` reached after streaming answers 200, so the 404s
are asserted by content; and Next's own error boundary reports a
`style-src-elem` violation on the 404 page in WebKit.

---

## References

- `apps/business/src/lib/nav.ts`, `src/lib/membership.ts`, `src/lib/server/memberships.ts`
- `apps/api/src/modules/business/me-businesses.controller.ts`,
  `modules/business/activity/`, `modules/geo/service-areas/business-service-areas.controller.ts`,
  `modules/entitlement/plans/plans.controller.ts`
- `apps/api/src/migrations/1789002200000-AddClosureReopenRequests.ts`
- `apps/business/e2e/claim-to-masonry.spec.ts`, `e2e/billing-only.spec.ts`
- ADR-035, ADR-038, ADR-039 · PRD §12 questions 153–163
