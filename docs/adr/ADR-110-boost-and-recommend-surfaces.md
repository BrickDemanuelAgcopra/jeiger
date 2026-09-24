# ADR-110 — A screen asks the flags a route does not; a package priced in two markets answered one price; and a deliberate 503 is indistinguishable from a crash

- **Status:** Accepted
- **Date:** 2026-09-24
- **Task:** P87e · TASK-087e
- **Refs:** PRD `EVT-10`, `PROF-6` (and `ADS-2`, `AUTH-6`) · PDD §4 (`ads`,
  `profile`), §13, §16, §21 · feature map §2 row 22, §11 row 12, §26, §39,
  §40 (Advertising ▸ Boosts/Spotlights) · ADR-054 (bearer credentials) ·
  ADR-087 (the ad auction and promotions) · ADR-105 (where an organizer's
  console lives) · ADR-106 (the organizer's Event Boost) · ADR-109 (recommend
  a profile) · PRD §12 questions 657, 660, 674, 678, 680–683 ·
  `apps/web/src/lib/boost-view.ts`, `apps/api/src/modules/ads/ads.store.ts`

## Context

ADR-106 and ADR-109 built `EVT-10`'s Event Boost and `PROF-6`'s recommendation
link and left **every surface** to this prompt. Both were walked with `curl`,
which is not the same thing: building the first caller of an API is what finds
out whether it works, and this is the eighth consecutive prompt where it found
something no gate could — this time three things, one of which is money.

`Pending_Tasks.md` named four apps. One of them turns out to have no surface to
build, and that is a finding rather than an omission (§4 below).

## Decision

### 1. A screen gated by a flag the route does not ask must ask the flag itself

`GET /ads/packages` is `@Public()` and ungated: the `event_boost` and `ads`
flags are asked **in the service, at the buy** (P82b's rule, because a route
carrying no `@Requires()` is a route the guard never runs). So a Boost screen
that read only the catalogue would draw a whole purchase form, take a headline,
a package and an audience, and refuse the submit.

`/events/:id/boost` therefore reads `GET /flags/evaluate` for itself, through
`myFlagsOf` — which carries the session **and the edge headers**, because a
country-targeted flag resolves off for a caller whose country the request does
not carry. It asks for `ads` **and** `event_boost` and requires both, which is
`PromotionService.boostsOn`'s own rule: either one off is the whole feature off,
and it would be dishonest for one half to keep selling.

That answer and the guard's can disagree for the length of the flags cache. So
the flag decides what to **draw** and the purchase decides what **happens**, and
the panel words `boost_unavailable` for the window in between. The list half is
never gated either way: a boost bought before the switch was turned off stays
listed and stays cancellable, because turning a capability off must stop new
purchases rather than strand money somebody already spent.

### 2. `ad_package_prices` had no unique primary column, so a package priced in two markets answered one price

`ad_package_prices` has no single-column key: its logical key is
`(package_id, country)` and `country` is null for the global row, which is why
`AdPackagePriceRow` declares `package_id` alone as its `@PrimaryColumn` (a
TypeORM primary may not be null). **TypeORM's identity map deduplicates a `find`
by the declared primary key**, so `AdsStore.withPrices` answered exactly one
price per package — whichever the driver returned first.

It shipped at P79 and survived P87a because every test and every walk priced a
package **once**. The Boosts/Spotlights console is the first thing on the
platform that can create a package with two, and the answer disagreed with the
table on the first try.

It was not cosmetic. `packagePriceFor` resolves the buyer's country against
that list, so a market with its own price was charged the **global** one — or
told the package is not sold there, when it is. `withPrices` now reads raw rows
through `manager.query`, bypassing the identity map entirely, which is the
arrangement this module already uses for its CTEs. Three integration tests
construct the two-price state and assert the read, the table and the price
actually charged; mutation-checked by reverting the store, where two of the
three fail and the third passes — because which row survived the dedup was
never deterministic. Recorded as PRD §12 q681, with the open half being whether
any other entity declares a primary column that is not unique in its table.

### 3. A module's deliberate 503 reaches a client as "An unexpected error occurred."

`AllExceptionsFilter` strips a **5xx** of both its message and its `details` on
purpose — _"the specifics of a fault of ours are reconnaissance"_ — and
`detailsOf` returns `undefined` for any status ≥ 500. That is right for a
`QueryFailedError`. It is wrong for the 503s modules raise as _product_
answers: buying a boost on a deployment with no Stripe key answered
`{"code":"service_unavailable","message":"An unexpected error occurred."}`
while the log carried `This deployment cannot take payments yet`, and the
filter logged it as an **"Unhandled exception"**, which it was not.

Nothing was changed in the filter: whether a module's deliberate 503 should
keep its reason is an API-wide security posture and not a surfaces prompt's to
decide (PRD §12 q680). What the surface can do is word the **status**, so
`service_unavailable` is in `BOOST_REFUSALS` and says "Nothing was charged" —
true of every 503 on that path, and a great deal better than "an unexpected
error occurred" for somebody who has just pressed Pay.

The same finding means every 503 branch in every surface's `Read<T>` reads a
`reason` that is always `undefined`.

### 4. `apps/business` gets no Event Boost surface, and cannot

The pending line named "`apps/business` the group organizer's boost where a
group owns the event". Both halves of that premise are refused by an earlier
decision this prompt series made:

- `assertOrganizerOwned` admits `EventBookingFacts.organizerUserId` **alone**
  (q660 — spending somebody's money is not the same permission as editing their
  event), so a group editor is `subject_not_owned`;
- the group console has **no per-event screen at all**, because q657 put the
  organizer's event consoles in `apps/web`: `apps/business` is scoped to
  `/b/:businessId` and `/g/:groupId`, and most events have neither.

Building one would have meant inventing a group events console §10 does not
name, or widening `assertOrganizerOwned`, which q660 deliberately left open.
Neither is a surfaces prompt's to do, so nothing was built there and the reason
is q682. A _business_ boosting an event at its own venue is P79's separate
purchase and belongs in the advertiser console, which is TASK-093's.

### 5. The Boost is the organizer's, and the page says so rather than 403-ing

`isOrganizerEvent` answers "may edit", which is the organizer **or**
`permission.event.edit` at the event's group. `assertOrganizerOwned` admits the
organizer alone. So the event page draws the Boost button only for the
organizer — which needs an identity, and asking for one on every view of a
public event page would be a request per reader for a control almost nobody is
drawn, so `myProfile()` is read **only** where `organizer && published` already
holds. An editor who follows a stale link is drawn a sentence naming why, not a
form that would be refused.

### 6. Every rule two surfaces will apply moved into contracts first

`apps/mobile` builds the same two features next (TASK-087f), so the bar is
P56's: could a second copy _decide differently_? `boostsForEvent`,
`BOOST_COUNTED_STATUSES`/`boostIsCounted`, `campaignCancellableByBuyer` and
`ORGANIZER_BOOST_REFUSALS` are in `@jeiger/contracts`; a path and the list of
refusals this app has _worded_ stay in `apps/web`.

Two of them restate an owner's own predicate rather than a plausible
paraphrase, and the difference mattered both times. `BOOST_COUNTED_STATUSES` is
`liveBoostCount`'s SQL — `awaiting_payment`, `in_review`, `active`, `paused` —
and is deliberately **not** "everything that is not terminal": `rejected` and
`suspended` are both non-terminal and neither is counted. The first draft used
the terminal list and was wrong. `campaignCancellableByBuyer` is derived from
`AD_CAMPAIGN_TRANSITIONS`, so the Cancel button is drawn exactly where
`cancelOwn` would accept it (P81b).

### 7. A refusal carrying a number the app cannot read keeps the API's sentence

`too_many_boosts` says "You can have 3 boosts running or waiting at once", and
that 3 is `ads.organizer_boosts_max`, a region-scoped config row nothing in
`apps/web` can read. A wording written here could only say "too many", which is
the same refusal with the useful part removed — so it is deliberately absent
from `BOOST_REFUSALS` and the API's own message is shown. For the same reason
the panel reports how many of _this event's_ boosts the cap counts and never
what the cap is.

`ads.organizer_boosts_max` did reach `GET /admin/ads/rules` in this prompt: it
was added with the Event Boost at P87a and left out of `EXPLAINED_KEYS`, so the
one key bounding a person's boosts was the one the ads console could not
explain. Found by building the first caller of that route.

### 8. The one bearer link on this platform that is read with a session

An invitation, a gift code, a pay link, a survey and a Share Date are answered
by somebody who may have no account, and each of those pages is in
`PUBLIC_PREFIXES` for that reason. `/r?t=` is **not**, and that is ADR-109 §2's
decision arriving on a screen: a recommendation names a profile, and a profile
is signed-in only on purpose (q51). So `proxy.ts` carries a signed-out
recipient to sign in and straight back, with the link **still unspent** —
because reading never spends it.

Three consequences the page had to carry:

- a **401** is the session, not the link. Telling somebody their friend's link
  does not work, when what happened is that their session expired, is the wrong
  sentence and sends them to the wrong remedy — so `signed_out` is its own
  state with its own way back in.
- the token now sits in `/login?next=%2Fr%3Ft%3D…` for the length of a sign-in.
  `t` is already in `SENSITIVE_KEYS`, so it is out of pino and out of the
  OpenTelemetry span; what it was not out of is the `Referer` of anything that
  page loads. `/login` now sets `referrer: 'no-referrer'` and `noindex`, which
  every other bearer page here already does (q683).
- both display names can be `null` for a perfectly real pair of people, because
  registration writes `users.display_name` and no `profiles` row (q678). The
  page says "someone" rather than rendering a gap.

### 9. The sender's list exists so that revoking has a caller

A recommendation **does not rotate**: minting again makes a second link and
leaves the first working, because it is a message to a particular friend (q674).
So an account accumulates them, and `DELETE /me/recommendations/:id` is how one
is withdrawn — without `/settings/recommendations` that route would have no
caller at all, and a route nobody can reach is a capability nobody has (P86c).

Nothing on that screen shows a link, ever: the row keeps a SHA-256 and the URL
was answered once, at the mint. A "show it again" control is not missing — it
is impossible, and the screen says so. Revoke is drawn from the store's own
predicate (`accepted_at IS NULL AND revoked_at IS NULL`), which means an
**expired** link is still revocable: withdrawing is about the sender's intent
rather than about whether the link would still work.

### 10. A console built inside an unbuilt section, because nothing else can put a boost on sale

Advertising ▸ Boosts/Spotlights ships with `permission.ad.read` while the
Advertising section stays TASK-095's — the Money precedent, pinned by
`nav.test.ts`'s `builtOrphans` map. `ad_packages` ships **empty** and nothing
else in any app writes one, so until this screen existed `EVT-10` was a feature
nobody could turn on.

Three lines it does not cross. The boosts themselves are **read-only**:
approving, rejecting and suspending a campaign is Advertising ▸ Campaigns'
review queue, and a console that decided for it would be a transition with no
honest owner. The `ads.*` rules are resolved and named, never edited — they are
`config` rows and Central Settings owns them. And "Spotlights" is P68's wallet
credit rather than a promotion package, so the screen **links** to the two
consoles that own it instead of offering a second editor for a `dating.*` key.

The price-line format is Subscriptions ▸ Consumables' own parser rather than a
copy: `GB GBP 2500`, `* USD 2999`, minor units, one per line. An operator who
prices a Notes pack in the morning should not learn a second syntax in the
afternoon, and two parsers of one format could only ever disagree.

## Consequences

- `EVT-10`'s Event Boost is reachable end to end for the first time: an
  operator puts a package on sale, an organizer buys one, and both halves are
  driven in a browser.
- A package may now be priced per market and be charged that way. Anything sold
  from a multi-priced package before this fix was charged the wrong price;
  nothing was, because nothing could create one.
- A 503 on the boost path reads as "nothing was charged" rather than as a
  crash. Every other 503 on the platform still reads as a crash, which q680
  records.
- `apps/mobile` has three features to build (TASK-087f) and every rule it needs
  is already in `@jeiger/contracts`.
