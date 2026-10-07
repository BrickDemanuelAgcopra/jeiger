# ADR-164 — The partner registry and affiliate attribution

- **Status:** Accepted
- **Date:** 2026-10-04
- **Task:** TASK-106c (payouts and the ordering reconciliation are TASK-106i — ADR-167 —, the consoles TASK-106f — TASK-106l since the 2026-10-05 split —,
  the dashboard and web TASK-106g — TASK-106p since the 2026-10-05 split)
- **Refs:** PRD `MON-4` ("partnerships/affiliates"), `MON-1` (every fee a `fee_schedule` row) ·
  feature map §39 row "Partnerships & affiliates" ("affiliate links on products/venues",
  "Affiliate link generation for businesses", "Partner registry, affiliate program (commission
  rules, tracking codes, cookie windows), payouts, fraud checks") · PDD §4 (`monetization`), §5.2,
  §13 · ADR-079 (sponsored clicks, the salted network key), ADR-121 (attribution, `partner_id`),
  ADR-162 (the commission engine) · PRD §12 q788 (updated), q1108–q1115 (new)

## Context

Feature map §39 gives partnerships and affiliates one row and three columns. A brand or an
affiliate gets links to products and venues; a purchase made through one earns it a commission;
the Super Admin keeps a partner registry, the commission rules, tracking codes and cookie
windows, pays partners out and checks for fraud. The dashboard column says a business can
generate affiliate links.

Three things existed already:

- `fee_schedule.partner_id`, the first rung of the resolution ladder, with no foreign key. Since
  P92a it waited for a registry (q788). TASK-106a put a program's id in it (ADR-162).
- Gifts (P76): a signed-in sender buys a product at a business. `gift.updated` announces every
  change, ids only.
- The ads module's click rules (P79): an invalid click is recorded, never charged, and answered
  like any other; no address is stored, only a hash over a day's salt kept in Redis.

The task was split before any code: attribution here, the money that pays it in TASK-106i.

## Decision

### 1. One registry, three kinds

`partners` holds what `fee_schedule.partner_id` names: an `affiliate`, a `brand` or an
`integration` (an ordering provider, in 106i). Only the first two carry links. A partner may **be**
a business — it then links from that business's dashboard — or **be** one account; either is who
a self-referral is. It moves `pending → active ⇄ suspended`, and `terminated` from any of them.
One live partner per business and per account (partial unique indexes). A business applies from
its dashboard; only an administrator activates (q1108).

`partner_id` stays one FK-less dimension. A registry partner's id and a program's id (ADR-162)
are both uuids from `gen_random_uuid()`, so they cannot meet; the program is **not** re-pointed
at a partner row.

### 2. A contract carries the window; the schedule carries the rate

`partner_contracts` is `draft → active → ended`, one active per partner (activating another ends
it in the same transaction). It states the dates, the **cookie window** (1–90 days) and the
attribution model (`last_click`, the only one). **The rate is not on the contract.** It is an
`affiliate_commission` `fee_schedule` row keyed on the partner (or a region's, or none), written,
previewed and audited at `/admin/fee-schedule` like every other rate (`MON-1`).

`affiliate_commission` is filed under `MON-4` (`wave: 'later'`). JEIGER pays it, so no account's
plan is ever in force for it (`STREAM_PAYER_AUDIENCES` is empty). It ships with no row, so a fresh
deployment pays nobody (q1110).

### 3. A tracking code, a click, then a claim

- **A link** points at a public product or a published listing (a venue). Making one is asked at
  the act: the `affiliates` flag in the partner's country, an active partner of a linking kind, a
  contract in force, a target that exists, and a target that is **not the partner's own**
  (`own_target`). Its code is ten characters from a CSPRNG over thirty letters without
  look-alikes; the database's unique key catches a collision and the service draws again.
- **A click** is public (`POST /affiliate-clicks`, waived `beacon`, in the token-guessing throttle
  bucket). It records the click with **its window fixed then** (`expires_at = clicked_at +
cookie_window_days`) and answers the target and the click id. Every way a link cannot be
  followed is one reason, `unknown_code`.
- **A claim** binds a click to the signed-in account (`POST /affiliate-clicks/:id/claim`, or at
  once when the click arrives with a token). The first claim wins; a closed window cannot be
  claimed; it answers 204 whatever happened. An impersonating administrator claims nothing.

A purchase is made by an account, so only a claimed click can credit one. The web keeps the click
id in an `HttpOnly` cookie and the phone in its secure store until sign-in (106p, 106s — split from 106h on 2026-10-06). That is
the cookie window.

**As built at TASK-106p:** the shared address is `/a/<code>` on `notification.web_base_url`
(`affiliateLinkUrl`, answered as the link's `url`). The web's `/a/:code` route records the click
with the forwarded client and lands on the target's public page; the cookie (`jg_aff`) keeps up to
ten click ids, each until its own window closes, because the rule below picks the last valid click
**covering** the purchase and a later link to another product must not erase an earlier one; and
`writeSession`, where every web sign-in and refresh ends, claims them (PRD §12 q1139–q1142).

**As built at TASK-106s:** `/a/*` is claimed in the iOS association, and the phone's
`app/a/[code].tsx` records the click itself — `surface = 'phone'`, **no session sent** — then keeps
the id in the secure store under the same rules (the codec moved to contracts:
`keepAffiliateClick`, `affiliateClaimAnswered`) and claims it in a second call: at once when signed
in, otherwise at `adoptSession`, where every phone sign-in and refresh ends. Kept clicks survive
sign-out on both surfaces (PRD §12 q1148).

### 4. Attribution: last click, refused rather than reassigned

The buyer's claimed clicks from the last 90 days go to `affiliateVerdictOf` (contracts, property
tested):

1. **Coverage.** A product link covers that product; a venue link covers anything the business
   sells.
2. **The window holds** the purchase instant: `clicked_at ≤ paid_at < expires_at`, and the click
   was **claimed no later than** `paid_at` — signing in after paying cannot bring an old click
   forward (q1115).
3. **Last click.** Of the valid clicks that pass 1 and 2, the latest decides (a tie goes to the
   larger click id).
4. **Refused**, in this order, when:
   - its partner is not `active` now (`partner_inactive`);
   - the buyer is the partner — its account, anybody holding a role at its business, or a
     purchase from its own business (`self_referral`);
   - the purchase came sooner than `affiliates.min_seconds_to_convert` (`too_fast`).

A refused conversion is recorded for the fraud review and earns nothing. It is **never handed to
an earlier click**: re-assigning would reward a second partner for a click the rule judged
irrelevant.

### 5. One decider applying a purchase's state

The first source is gifts. `GIFT_FACTS` (commerce, read-only) answers what a gift's purchase was
worth, who sent it, when it was paid and whether the money has gone back (refunded, charged back,
or refunded at expiry; breakage kept stands). `AffiliateGiftsListener` (`api-worker`) applies that
**state** on every `gift.updated`:

- paid and standing → attribute, once (`UNIQUE (source, source_id)`);
- undone → reverse an attributed conversion, once (`UNIQUE (conversion_id, kind)`).

So order and redelivery do not matter: a refund that arrives first attributes nothing, and a
replay changes nothing. The flag is asked when attributing, never when reversing.

### 6. The commission is fixed when it is attributed

`resolveFee('affiliate_commission', gift region, —, partnerId, paid_at)` is applied to the
product's price. The winning row's terms are copied onto the conversion (frozen by
`affiliate_conversions_guard` with the amount, currency, partner and click), and the result is
capped at the price — the TASK-106a engine (`referralCommissionOf`). No row, or a row in another
currency, fixes the conversion unpriced for good. It is accrued as one append-only entry, and a
reversal appends one entry for the net. **No money moves here**: paying partners out is TASK-106i.

### 7. Fraud checks that look like good clicks

- **Velocity.** Clicks on one link from one network beyond `affiliates.click_velocity_per_hour` in
  a clock hour are recorded `velocity`. The network is `SHA-256(day salt ‖ address)`, the salt
  minted per UTC day and kept only in Redis, so no address is stored. An unreachable counter or
  salt fails closed: the click is recorded and can never earn.
- **Self-referral** is marked at the claim and refused again at attribution.
- **Too fast** is refused at attribution.

Each is answered exactly like a good click (q1112).

## Consequences

- `partner_id` now names registry partners on `affiliate_commission` and programs on
  `referral_commission`/`certified_membership`. q788 is answered for affiliates. Ordering providers
  become `integration` partners in 106i.
- A business that is an affiliate earns on **other** businesses' products and venues, never its
  own. Brands and individual affiliates have no portal: an administrator makes their links (q1114).
- The partner sees what each link earned and never who bought. Erasure detaches the buyer and the
  claimer and terminates a partner that was only the erased account (q1108).
- Only gifts convert today. A venue link therefore earns on gifts of that business's products and
  on nothing else yet (q1113).
- Open questions: q1108–q1115.
