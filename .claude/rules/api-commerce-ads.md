---
paths:
  - 'apps/api/src/modules/commerce/**'
  - 'apps/api/src/modules/ads/**'
  - 'apps/api/src/modules/services/**'
  - 'apps/api/src/modules/monetization/**'
  - 'apps/api/src/modules/entitlement/**'
---

# Money: wallet, gifts, settlements, store billing, ads, services leads

Patterns learned while building these areas, moved verbatim from the root CLAUDE.md.
Loaded only when Claude works with files matching the paths above.

- **A credit two sources grant, one counter, and a gate a pack must pass (`modules/commerce/wallet`,
  `modules/dating/consumables`, TASK-068).** When a plan **grants an allowance of something a person can also
  buy**, both land in **one counter** — the wallet: the `quota` cell's weekly answer becomes an **expiring grant
  lot** at the first touch of the period (`walletGrantKey` unique), spent before a pack, and `QuotaService`
  never counts the key (a second counter is a second reset semantics). A route spending such a credit carries
  **no `@Requires()`** (which would refuse a Free buyer at `plan`) and is waived **`wallet`**: `WALLET.spend`
  asks `can()` itself, refusing at flag/geo/mode/role and treating plan/quota as "no grant". Keep **lots, a
  snapshot and an append-only ledger** under one per-account advisory lock and state the invariant as a pure
  function (`walletViolations`) run over the real rows; **settle expiry lazily on every touch** so the sweep is
  bookkeeping. Two PostgreSQL facts bit: `INSERT … ON CONFLICT DO UPDATE` **checks the CHECKs on the row it
  proposes**, so a debit upsert on `balance >= 0` always fails — update then insert under the lock; and a
  refusal after a settlement is raised outside the transaction (P58). A purchase is **recorded pending before
  the provider**, credited on the webhook **once** (unique on the transaction), and a webhook that beats the
  checkout claims the row by metadata the server set. A premium **view** of people is **a different response
  shape, not a blur** — the blurred shape carries no identifying fact and `.strict()` refuses one. A **boost
  multiplies `(1 + score)`** so it lifts a pool that scores zero. A **daily set** is stored per day keyed by a
  pure `dayOf(local, refreshTime)`, drawn by the first read; the job only warms it.
- **Money held for somebody else, and a bearer code that is redeemed for it (`modules/commerce/gifts`,
  TASK-076a).** When the platform takes money now and pays a third party later, **refuse the sale unless the
  payee can be paid** (a payouts-enabled Connect account) — money held for a payee that may never exist is a
  liability with no owner. **Fix the terms on the row at sale** (price, fee, commission and the fee row cited),
  so a later `fee_schedule` edit cannot move a bargain already struck; resolve regional fees for the payer's
  request country. A **decision commits before money moves**: lock → re-read → transition table → write +
  append-only transition row → commit → transfer/refund/announce, each money call keyed by what it pays for
  (`gift-payout:<id>`, `gift-refund:<id>`) so a console retry reuses the recorded row. Two machines when two
  things can fail separately (`status` vs `payout_status`: the person has their product even if the transfer
  failed). A **redeemable code** is a CSPRNG value, stored only as SHA-256 (unique), sent where only its owner
  reads it (email/SMS, never push or inbox) and **rotated to reveal** in the app; redemption is scoped to the
  redeemer (a code for another business is the same 404 as none) and throttled in the token-guessing bucket.
  A deadline with a money outcome (breakage) is **settled on every touch** under the row lock, the sweep is
  bookkeeping, and the policy ships as the reversible, consumer-protective choice (refund) until someone
  decides otherwise. A new PII column sealed through `CONTACT_VAULT` needs the field on **both**
  `ContactField` and `PiiField` (and the vault picks email vs phone by the field's suffix). A new BullMQ
  queue is a `QUEUE_NAMES` entry **and** an `api-worker` `queues` claim in `values.yaml` (`verify.sh
--update`). On Windows, a Python patch must open files with `newline=''` or it rewrites them CRLF.
- **Money owed for another module's decision, collected over days (`modules/commerce/settlements`, TASK-077a).**
  A flow that charges people for what another module decided **reads the decision through a read port the owner
  defines** (`COST_SHARE_SETTLEMENT`, `VENUE_BOOKING_FACTS`) and **fixes the terms when it opens** — the total, the
  parties, the deposit, the stream, the policy — so a later edit cannot move money already owed. Its deadlines are
  **columns** (`charge_due_at`, `payout_due_at`, `pay_by`, `next_retry_at`, `next_reminder_at`); a delayed job mirrors
  the two that need precision and carries the instant, and one sweep reads the rest, so no per-reminder job has to be
  found and removed. **Every server-confirmed attempt is a new PaymentIntent and a new ledger row** (the failed one is
  evidence); an intent the payer's browser confirms stays `pending` through a failed card, because Stripe lets them try
  again on it — advancing it to `failed` would refuse the success that follows. A **bearer link that must be re-sent is
  re-minted** (only the hash is stored, so the old link dies with each ask), and money that **arrives for something no
  longer open is refunded**, keyed on the transaction, never kept. An **undecided reversal counts against its parent but
  does not close it**: a chargeback marks the charge `disputed` and `LedgerService.closeDispute` recomputes it from what
  is still live (q472) — a status the processor can still reverse must never be a terminal one.
- **A purchase a third party already made, and its notifications (`modules/commerce/store`, TASK-078).** When a
  store (App Store, Play) takes the money before JEIGER hears of it, **record what was sold, never refuse it**: map
  the product through the catalogue whatever the plan's status (`planForStoreProduct`), and treat every door —
  the phone's verify, a restore, each store's webhook — as **one decider applying state, not events**: re-derive
  the subscription from what the store says now, key it on the store's own id (`(store, store_original_id)`),
  and refuse only a snapshot older than the stored `store_state_at`, so order and replays stop mattering. A
  signed receipt is a **bearer credential until bound**: hand the store an opaque per-account token
  (`store_accounts.app_account_token`) that it signs back, and let `ownerOf` answer for all four doors (first
  presenter owns a tokenless one, q491). **Verification stays outside the port and runs unmodified in tests**:
  Apple's `SignedDataVerifier` against committed public roots, fed a chain the suite generates with Apple's
  policy OIDs (`test/support/apple-signing.ts`); a Pub/Sub push's OIDC token through `OAuth2Client` with the
  suite's own key — and check the token was minted **for the configured service account**, not just by Google.
  A vendor library may refuse to build what the docs imply (no production verifier without the app id) — find
  out from the library, not the docs. A catalogue that feeds a CHECK gained a value (`revoke`) → its own
  migration file beside the table (`WalletRevokeReason`), so suites that only borrow the billing table need not
  apply the wallet's. On the phone, a native store SDK is **imported inside a `try`** and **one session per
  signed-in account** holds the account token and the only listener; the server records before
  `finishTransaction`, and a pending purchase is never finished.
- **One decision service behind every surface that sells a slot, and money in two funding shapes
  (`modules/ads`, TASK-079).** When several pages must show something another module sells per viewer — a
  sponsored unit — the seller exports **one `@Global()` port** (`SPONSORED_UNITS`) the page owners inject
  **`@Optional()`** and only _label_ with (`sponsored: true` + a tracking id); they never rank, filter or price. A
  registry in the page's module is the wrong shape when that module is neither global nor in every composition
  root (the feed). What depends on the viewer or on a moving budget is **placed after the slice** of any cached
  ordering, never cached with it (`interleaveSponsored`). A figure charged per event is accrued in **milli-minor
  integers** (`chargeMillis`) and rounded down once, at the invoice; a Redis budget is **taken, then given back
  on overshoot** (`INCRBY`/`DECRBY`, `takeUpTo`) rather than read-then-written. A served thing's **random id is
  its click's only credential**, looked up in Redis for the window; an invalid click is counted, never charged,
  and answered identically. An address is never stored: viewer keys hash over a **per-day random salt kept only
  in Redis**. A capability a business buys but a _person's_ card pays for names a **billing member**
  (`permission.billing.manage`) through a commerce port (`AD_BILLING`); **postpaid** spend is invoiced for
  _completed_ local days under the payer's lock, charged after commit, and a decline stops the service
  (`past_due`) rather than retrying; **prepaid** purchases keep their intent open through a browser-side decline
  and refund money that arrives for something already cancelled (the ADR-085 rules). A number no document
  states (auction weights, budget bounds) has **no default and a closed or empty shipped state**, so a fresh
  install sells and serves nothing until an operator decides.
- **A capability the other party holds, asked at the act (`modules/services`, TASK-080).** When a consumer
  exercises something a **business** buys (`raq`: receiving a quote request), the consumer's route carries **no
  `@Requires()`** (waived `universal`) and the business's capability is asked **service-side of each business,
  at the act**: `EntitlementResolver.can({ userId: owner, audience: 'business', roles, categoryIds, country },
key, { consume: false })` — one question answering flag, `TAX-4` category and plan in the pipeline's order,
  a throw being "no". Its facts come from a narrow read port on the owner of the rows (`SERVICE_PROVIDERS`),
  and every such question runs **before** the row lock (P60); the decision under it is a **pure contracts
  function over the verdicts** (`planLeadDistribution`) with a unique key as the last word. The dashboard side
  carries `@Requires(key)` only on taking on work, never on saying no. A **figure measured from an act** (first
  response) is **one conditional update** fed by every door that can answer (the quote route and a
  `message.sent` listener on the lead's thread), and the rate is recomputed, never incremented. A **consumer's
  location** is rounded before it is stored and a business's view builder simply has no field for it. A
  **concurrency test forces the overlap** it is about — a store wrapper that pauses inside the transaction —
  and is mutation-checked: without the pause, `Promise.allSettled` never overlapped and a removed lock passed.
- **An advertiser who is a person, and a ranking term that already exists (`modules/ads`, TASK-087a).**
  When a module's one buyer becomes two, the widening is a **column and two CHECKs**, not a second
  engine: `ad_campaigns` names a business **or** an organizer, and everything postpaid —
  `advertisers`, billing members, invoices, `past_due` — stays the business's, because a person buys
  one prepaid package on-session with their own card, the way a gift and a ticket already do. The
  asymmetry is the design; writing it as a table in the ADR is what stops a later prompt widening the
  half that should not be. A rule that reads "at most one owner" must say **why** it is not an
  exclusive-or: `AUTH-6` cannot delete a row an append-only log references, so erasure **cancels then
  detaches**, and `(business_id IS NOT NULL OR organizer_user_id IS NOT NULL OR status =
'cancelled')` is that sentence in SQL. "One winner per business" becomes one winner per
  **advertiser**, namespaced by owner type — a business id and an account id must never collide. A
  capability §29's matrix sells no tier of gets **no feature key** (q543, sixth sighting) and no
  audience-mismatched borrow (`ads.campaigns` is `audience: ['business']`): a flag with an empty
  `gates` list, asked in the service, on top of the flag for the system it belongs to, and asked
  **only at the act that begins something** — listing and cancelling are never gated, because a
  switch turned off must stop new purchases rather than strand money already spent. Who may buy is
  answered by the **port the module already injects** (`EVENT_BOOKINGS.factsFor().organizerUserId`),
  and "anybody who may edit it" is a different permission from "anybody who may spend on it" — a
  question to record, not to guess. **A new signal reuses the term that exists**: `SRCH-4` names six
  ranking weights and q572 already refused a seventh, so a boost writes the same `featured` field
  `masonry.featured.buy` does, asked through a narrow `@Optional()` port that **never throws** — not
  featured is the ranking the platform already had, while a thrown read would take an event out of
  search because an advertisement could not be checked. Both ends of the window must reindex or the
  signal is left on by a timer nobody ran, so the domain event carries the **promoted subject** (the
  indexer cannot ask which event a campaign promotes without reading `ad_campaigns`). Two things only
  a live `api-core` shows: a **new flag key reaches the database only after `db:seed`**, and a
  process that asked for it before that caches the absent row as _off_ for the cache TTL — so a
  capability that refuses after the switch is flipped is a stale record, not a bug, and a restart is
  the probe that tells you which. And the whole refusal chain is worth walking with `curl` in order
  (flag → package on sale → priced here → ownership → live → cap → row → payment): it is how this
  prompt saw the row written and then cancelled by `closeUnpaid` when Stripe was unconfigured, which
  is the "row first, so a payment can never arrive for nothing" rule actually happening.
- **A second owner for rows that were one owner's (`monetization/public-api`, TASK-100h).** When a surface
  built for one owner (a business's API applications) must serve another (a Pro Network), keep the first
  owner's column and **add the second beside it, exactly one set** (`num_nonnulls(a, b) = 1`, one CHECK
  per table) — no `owner_type` column to keep in step. A table **keyed** by the old column gains a surrogate
  `id` and one plain `UNIQUE` per owner, so the previous release's `ON CONFLICT (old_col)` still finds its
  arbiter (backward-compatible, the rollback rule). Inside the module, services take `{ type, id }` and
  **one file** reads the column pair (`public-api.owner.ts`); stores match `a = $1 OR b = $2` with one
  parameter null, so two owners whose uuids happen to be equal still own nothing of each other — prove
  exactly that (a business and a network sharing an id) in the all-migrations suite. Lock and cache keys
  name the type. Every rule that was the old owner's by construction gets an explicit answer for the new
  one, recorded in PRD §12: whose **plan** (`audience` named explicitly, the q917 founder arrangement), who
  **pays** (whose permission), what it may **read** (a capability the new owner cannot have — leads — is
  refused at the write, narrowed again at the gateway and refused again at the resource), and what the
  **detectors** file (no case entity → record, do not file). Thread the change with a script driven by the
  compiler's own error positions (`string` → `ApiOwner` at each flagged argument) rather than by hand.
- **A buyer with negotiated terms, and a budget several campaigns share (`modules/ads/enterprise`,
  TASK-101c).** A third advertiser (an organization) is the P87a widening again: a column beside the other
  two under `num_nonnulls(...) <= 1`, one new kind, and **terms read at cache build from the row that
  states them** (the contract line), never copied onto the campaign — so ending, editing or a `past_due`
  contract changes serving within one cache lifetime without touching a campaign. A budget several
  campaigns share is **the same Redis counters under a namespaced pseudo-id** (`line:<id>`): the serve
  reserves a CPM impression against it, and the impression record carries `budgetId` so the click clips
  against the same counters while the per-placement statistics stay the campaign's. **Whoever is charged
  accepts**: an administrator offers, but only the payer (with a saved card) can make a contract active —
  never let a staff act start off-session charges on somebody's card. A catalogue entry that cannot run yet
  (display/video/CTV/audio) is `serving: 'none'` with no placement and no pricing, **refused by the schema
  and by a CHECK** (a line is invoiced), and is not a placement a route can be asked for. Match "is this
  location in the requested place" as **lineage ⊇ request ids**: two callers list the same lineage in
  opposite orders, and "shares any id" is merely "same country". Mutation-check with a script that copies
  the file aside and restores it in `finally`; on Windows force ASCII output (cp1252 dies on vitest's
  box-drawing summary). A committed snapshot that is **not fully sorted** (`check-catalogues.snapshot.json`)
  is edited textually, never re-dumped; `openapi-surface.json` is prettier-ignored but the tier files are
  not — regenerate, then `prettier --write` the tier files only.
- **Attribution that happens off the platform (`modules/ads/attribution`, TASK-101d).** When a fact
  arrives from outside (an advertiser's server, a check-in, a phone call), **credit the served thing, not
  the person**. A valid click stores a memo under the **unit's id**: campaign, placement, day, the
  location it was drawn as, and when it was clicked, but never the viewer. Every source then resolves to
  that id, and **one unique key on it** (`ad_offline_conversions.impression_id`) makes "attributed once"
  true across sources and replays. Only the insert that wins moves the Redis counter. An inbound signed
  body reuses the outbound recipe (`verifyWebhookSignature` over the **raw** bytes, the key's **id in a
  header** so no secret is tried after another, the secret **sealed**, not hashed, because every request
  needs it in clear). Answer every refusal by the rule that refused it, but make "not yours" and
  "doesn't exist" the same `unknown_unit`. Put the timing rule in one pure contracts function with
  named verdicts and a property test, and **move the clock in the test to the receipt instant**: a frozen
  clock makes every conversion "from the future". A second webhook family on a vendor port goes **one
  path segment deeper** under the same configured base (`trackingWebhookUrl`), so neither controller's
  route can match the other's requests. Two database facts only the all-migrations suite showed:
  TypeORM answers a bare `UPDATE … RETURNING` with `[rows, count]` (wrap it in a CTE), and a CHECK
  written as `(a = x) = (b IS NOT NULL)` also fires for an unknown `a`, which hides the catalogue CHECK
  beside it (write each implication on its own). **Giving a vendor resource back is local first**
  (TASK-101m, q1011): flip the row with a conditional `UPDATE` so it stops acting at once and only the
  caller that flipped it calls the vendor; record the vendor's acceptance in its own column
  (`provider_released_at`, a CHECK that it never precedes the local one) and let the existing sweep retry
  every row released here and not there. Calling the vendor first let one malformed ref 500 the release
  and keep a number ringing that its owner had stopped.
  **A code a person types for a bearer id** (TASK-101p, q987's counter code): mint it **on request, not on
  arrival**, from a CSPRNG over an alphabet without look-alikes, hold it in Redis **both ways** (`code → id`,
  `id → code`, each `SET NX` with the window's remaining TTL) so asking again answers the same code and two
  racing asks keep the first; redeem it only by people **at the scope the id was drawn for**, credit through
  the existing unique key, spend it after, and make every miss (typo, spent, expired, another scope's) **one
  reason**. Reuse the permission the people at that desk already hold rather than minting a role change.
  A widened CHECK catalogue goes through a new migration with `list(CATALOGUE)` interpolated and a
  hand-written `PRE_…` list for `down`, which deletes the new rows first.
- **A rule about one viewer, a list that forgets, and creatives with two approvers (`modules/ads/audiences`,
  `modules/ads/creatives`, TASK-101g).** When an advertiser's targeting needs facts other modules own,
  reuse the P100e shape **turned to face one viewer**: a closed rule vocabulary in contracts, a
  dependency-free registry in the seller (`AudienceRuleRegistry`, exported by the `@Global()` module and
  injected `@Optional()` by owners, because a root such as the indexer composes the owner without the
  seller), and `matches(rule, viewer, scope)` — never a list, a page or a count, so no rule can say who is
  in an audience. Put the **privacy guards in the registry, not in each owner** (a personal rule is never
  asked about a visitor; a rule whose locations all left is never asked), and prove them with a **spy
  resolver that would answer yes** — the owners' own checks masked both guards until the test did. In a
  serve, a resolver's throw is a "no" (fail toward showing less), the opposite of a send's; and a switched-
  off targeting flag means **not served**, never "served to everybody". Remembering viewers for later
  (retargeting) is a **Redis sorted set of salted viewer keys** with a per-owner salt that expires with the
  list, trimmed on every write, scored by the instant, with only the window's lower bound checked (another
  replica's clock may run ahead); erasure finds the salts by `SCAN`. A serve that remembered somebody says so
  on the impression record, so the click need not re-ask a flag. A creative a **third party lends its name
  to** has its own machine with that party as an actor before review, and an edit clears every decision;
  only `approved` rows ever reach the candidate cache. A card shape that draws only its subject needs the
  creative **on its tracking object** (`cardTrackingOf`), one function for every surface. A fixture typed
  as the whole row must gain a new nullable column as `null`, not leave it `undefined` — `!== null` then
  reads every fixture as "names an audience" and the suite looks broken for the wrong reason. The third
  party is **told who asks and that it is asked** (TASK-101m, q1012): the variant answer carries the
  asking owner's **name**, not only its id, and the move into its queue notifies the people who may answer
  (grants at the scope, then `can()` on each), after the commit, keyed by the row's `updatedAt` so a
  resubmission asks again. **Notify everyone who may answer, not only the direct grants** (TASK-101o): a grant
  at a parent scope reaches the child (`RbacService.can` walks `RbacScopeParentRegistry`), so recipients are
  the assignments at the scope **and at every parent the registry names**, then `can()` at the scope — a
  brand's own marketing members answer in their locations' queues and were never told. A **picture owned by
  another module's upgrade** (a listing's logo, `branding`) is answered by **that module's own rule through a
  narrow port** (`BUSINESS_BRANDING` → `PageUpgradesService`), and a signed URL is resolved **per serve**,
  never stored with cached candidates whose lifetime it may not outlive; a sensitive picture is dropped on a
  card, the name kept.
- **Money that buys another module's units, and every reversal that undoes it (`modules/commerce/coins`,
  TASK-102b).** When money buys something another module keeps a ledger of (RPS coins), commerce keeps
  **only the sale**: the catalogue, the charge (its own `type`/`stream`) and a **purchase row beside the
  charge** fixing what was sold plus what reversals have since taken (`revoked`, `unrecovered`, CHECKed
  to never exceed the sale); the units move only through the owner's port (`COIN_WALLET`), keyed on the
  charge, and the owner's module goes `@Global()` for that one export rather than being imported twice.
  **Every reversal door calls one reconcile** (console refund, decided dispute, store refund/revocation —
  find them all: `lifetime.reconcile`'s call sites are the list) that derives a cumulative target from the
  ledger row (a pure, property-tested `coinsToTakeBack`, rounded **against** the buyer only up to what the
  money paid for), holds while the charge is `disputed`, and takes the delta **up to the balance**
  (`takeBack` = `min(owed, balance)` under the owner's lock) — a fungible unit already spent is recorded
  unrecovered, never driven negative. Key each take-back by **what was settled before it**
  (`…:revoke:<settled>`), so a retried door replays and a later, larger reversal is a new step. Credit
  for **any status that means the money arrived** and reconcile straight after, so a reversal that beat the
  credit is not lost. A gate the buyer must pass (age) is asked **before the card** on the rail you
  control, and **not** on a store rail that already took the money (record what was sold). Two catalogues
  that both map store product ids refuse each other's ids at the write, or the decider has to choose.
- **A seller with a payee (`commerce/dues`, TASK-103a).** `PlatformChargeService` charged only the
  platform's own sales (fee = amount, no payee). A module whose money is **somebody else's** (an organizer's
  dues) reuses it by passing `payee: { userId, feeAmount, feeScheduleId }` and `useDefaultMethod`, both
  optional so existing sellers keep their posture; the new port fixes its type and stream (`dues` on
  `dues_fee`), maps `PlatformChargeRejectedError` to its own refusal, refunds through `RefundService`
  (Stripe first, `enforceWindow: false`, `idempotencyKey: <seller>-refund:<tx>:<amount>`), and announces its
  outcome on the bus beside the others — wired into both webhook handlers and `claimByMetadata`. Adding a
  constructor parameter to a webhook handler means every positional construction in the test suites needs
  the new stub (17 of them at P103a); append it by matching parentheses rather than by hand. Found on the
  way: `TicketOrderService.refund` recorded a pending reversal and **never called Stripe** (q1033) — a module
  outside commerce has no refund path but a seller port's. Fixed at TASK-103e by a **refund-only** port
  (`TICKET_BILLING`, ADR-154): a seller that charges through `LEDGER` + `STRIPE_GATEWAY` itself still refunds
  through `RefundService`, asked **before** its own transition; a seller-side metadata key rides
  `RefundService`'s optional `metadata`; and `LedgerReversalTooLargeError` (two presses reaching one idempotent
  Stripe refund) is mapped to the port's `not_refundable`, or it surfaces as a 500. If the row has moved by the
  time it is locked, the money has already gone back — log and answer the row, do not refuse.
- **An on-session-only seller (`commerce/donations`, TASK-103b).** A sale nobody is ever charged for while
  absent (a donation) takes **only the checkout and refund halves** of the seller-port shape
  (`DONATION_BILLING`): `PlatformChargeService.checkout` with a payee and a fee and **no payment method**, so
  the intent is confirmed by a card the payer enters in Elements and no saved card is read. Its refusals
  narrow to what can actually happen (`payments_frozen`, `not_configured`). A new ledger type and fee stream
  need the CHECK migration (`DonationFeeStream`, `OrderingFeeStream`'s shape), `SALE_TRANSACTION_TYPES`,
  `STREAM_PAYER_AUDIENCES`, `FEE_STREAM_CATALOGUE` (`wave: null` when no `MON-*` line names it) and
  `claimByMetadata`; the handler stub went into 19 constructions this time — script it by matching parentheses.
- **A price agreed once, and a commission that only ever moves by steps (`monetization/partners`,
  TASK-106a).** When a fee is owed on a figure the payer reports and may later revise (a referred job's
  value), resolve the `fee_schedule` row **once, at the first report**, and **copy its terms onto the
  row** (`fee_terms_json`, frozen by a trigger). A later edit to the schedule then cannot reprice work
  already agreed, and "no row" fixes the row **unpriced for good**, rather than letting it be priced by
  whoever writes a rate later. Keep what is owed as **append-only entries** (`charge` / `clawback`).
  Every change computes a new target under the fixed terms and appends **one step for the difference**
  (`commissionStepTo`). The entries then always sum to the current obligation, and a claw-back can
  never exceed what was charged; state both as property tests over random revision sequences.
  **Cap a commission at the figure it is a share of** (a fixed fee or a `min` floor must not make a
  cheap job cost more than it earned). When the schedule needs a dimension it lacks (here, a
  program), use `partner_id` for it: it ranks first and has no foreign key, so a program-keyed row
  overrides the region's. A catalogue CHECK is only seen by `check-catalogues.test.ts` when it is a
  **named** `CONSTRAINT x CHECK (col IN (${list(X)}))`; an inline unnamed one silently escapes the
  drift guard. A suite that needs fresh append-only tables per test takes **its own migration down
  and up** in `beforeEach` (`TRUNCATE` is refused by the very triggers it tests), after migrating
  every file once in `beforeAll` with `CREATE EXTENSION postgis`.
- **A periodic bill over obligations another flow appends (`monetization/partners/billing`,
  TASK-106b).** When a bill collects append-only entries something else writes at any time (commission
  steps), **claim each entry with a line row keyed `UNIQUE (entry_id)`**, never with a date range: an
  entry whose transaction commits after the run read the window simply lands on the next bill. Keep the
  bill's arithmetic as a pure contracts function **and** as CHECKs (`amount = GREATEST(total, 0)`,
  `credit = LEAST(total, 0)`), and carry a negative total forward as a credit rather than refunding it;
  property-test that charged plus credit held equals everything owed over random histories. A per-period
  fee asked "once a month" needs a **decision row written whatever the answer** (priced, free, switched
  off) — without it the candidate query keeps returning every unpriced member and a batch limit starves
  the rest. A standing that payment can restore (`past_due`) is a **column beside the state machine**,
  read by the one store method every privilege goes through (`certifiedOf`), never a transition an
  administrator would have to undo. A new migration whose tables reference an earlier one's breaks every
  suite that takes the earlier one **down** per test: take the new one down first and up last, and a
  `TRUNCATE` assertion on a now-referenced table must name the referencing table too, or the foreign
  key refuses it before the trigger the test is about.
- **Credit for a purchase another module owns, decided by state (`monetization/affiliates`, TASK-106c).**
  When a commission depends on a purchase someone else records (a gift), take **ids only from the event**
  and read the rest through a **read-only port on the owner** (`GIFT_FACTS`). The port answers a _state_:
  paid, and whether the money has since gone back. The listener then does what that state says: attribute
  once (`UNIQUE (source, source_id)`), or reverse once (`UNIQUE (conversion_id, kind)`). A refund that beats
  the payment's event attributes nothing, and a replay changes nothing. Fix whatever a later edit could move
  **at the moment it is given**. For a click, that is its cookie window (`expires_at`). For a conversion, it
  is the fee row's terms, frozen by a trigger together with the amount, partner and click. Keep the decision
  as one pure contracts function with **named verdicts** (`none` / `attributed` / `refused`). A refused
  last click is **recorded, never reassigned** to an earlier one. A fraud check answers exactly like a good
  click. Every way a code cannot be followed is one reason. A claim answers 204 whatever happened. Two
  traps the suites caught:
  - a nullable catalogue column must use the plain `CHECK (col IN (${list(X)}))`, because `NULL` passes a
    CHECK anyway. `IS NULL OR col IN …` escapes `check-catalogues.test.ts`;
  - a mutation such as `false && x` does not compile (TS flags an always-falsy expression), so it proves
    nothing. Mutate a `return` into `void 0;` instead.
- **Selling data about people, k-anonymous by construction (`monetization/data-licensing`, TASK-106d).**
  When a product releases aggregates over rows other modules own, make each owner a **source** in a
  dependency-free `@Global()` registry. A source answers one **fact** per person and thing: the
  subject id, dimensions already coarse (a month, not an instant) and integer measures. The seller
  then does three things in one pure, property-tested accumulator:
  - **consent first** — the page's people are looked up and a no is _not in the input_;
  - **distinct people per cell** — never rows, which is q569's trap;
  - **a cell below `k` withheld whole**, reporting how many cells were withheld and never how many
    people were in them.
    Refuse identifier-looking column names at **every** layer (source schema, write, accumulator, a
    CHECK). A `k` floor is a number that decides against people, so it ships with **no default** and
    the product releases nothing until it is set. A delivery that is "a feed" can be **pulled once
    per period** under `UNIQUE (licence, period)` with no queue. Log every read in an append-only
    table that erasure may only null. A list "newest first" must order by **its own instant**, with
    the cursor's row looked up for the keyset: a random uuid is no order at all, and the integration
    suite caught it.
- **A decision made per page for a renderer that cannot ask, and a vendor port nobody implements yet
  (`modules/ads/email`, `modules/ads/syndication`, TASK-106e).** When a per-recipient decision (which
  sponsored unit an email carries) belongs to a module the rendering process does not compose
  (`notification-worker`), make it **where the send is triggered**: the sender asks a `@Global()` port
  (`EMAIL_ADS`, injected `@Optional()`, never throws) and triggers **once per group** of recipients with
  the same answer. Then three rules keep a retry from sending twice:
  - **remember the decision before you count it** (a Redis hash per send key over **salted** recipient
    keys), so a crash under-counts rather than charging for an email nobody got;
  - **derive each group's trigger key from the remembered decision**, never from what is live now — a
    booking a page itself exhausted must not regroup its retry;
  - a page that decided "nobody" leaves **one marker key**, not a field per recipient.
    A variable a template must always see is supplied always (`{ shown: false }`), and copy that may meet
    the previous release guards the top level first: strict Handlebars throws on `{{#if a.b}}` with `a`
    missing but not on `{{#if a}}`. Refresh seeded copy only where `version = 0` and no `updated_by`. For an
    integration no document names (an ad network), ship **the port and the registry, no adapter**, and refuse
    to activate a row whose adapter is not registered; parse whatever an adapter answers. A sweep that runs
    a vendor action from a pure decision (`syndicationActionFor`) must **withdraw** when its switch goes off if
    the spend is not yet invoiced. Two traps: TypeORM answers a `WITH … UPDATE … RETURNING` at the top level
    with `[rows, count]` too (put the UPDATE in its own CTE and `SELECT` from it), and oxlint's
    `no-array-fill-with-reference-type` flags any method called `fill` — name a port method otherwise.
- **Paying out what others accrue, and settling a third party's claims once (`monetization/affiliates`
  payouts, `restaurant/ordering` statements, TASK-106i).** A payout over append-only entries **claims
  them by line** (`UNIQUE (entry_id)`, a composite foreign key onto the entry so a line cannot misstate
  it), decided by one pure contracts function: accruals once past a hold, **reversals at once** — a
  refund after the money left is carried against the next payout, never a claw-back from a bank — and
  nothing claimed while the net is under the currency's minimum. A **SQL pre-filter** with the same
  arithmetic keeps a small balance from starving the batch; the pure function, re-asked under a
  per-partner advisory lock, decides. Give the ledger row and the Stripe transfer **one key**
  (`providerRef` = idempotency key = `<seller>-payout:<id>`), and never pass the transfer id to
  `advance` — it would overwrite the reference the next retry looks the row up by. A hold and a minimum
  decide when somebody is paid, so they ship with **no default**. A partner registry another module
  needs one fact from goes `@Global()` for **one port** (`ORDERING_PARTNERS`), injected `@Optional()`.
  A third party's statement moving your claims is **recorded by finance** when no API is documented,
  one per `(provider, reference)`; each line locks its claim `FOR UPDATE` and a pure outcome function
  decides, the ledger is advanced **inside** the transaction (`advance` answers a row already at its
  target unchanged, so a failed commit is simply recorded again), and "settled once" is a column a
  trigger freezes plus a partial unique index on deciding lines. Found on the way: a cancellation path
  that reversed **any** non-cancelled claim would have refunded a rejected (`failed`) one — reverse only
  what succeeded. Two suite facts: a migration whose tables reference an append-only one must drop
  freely in `down` (refusing because rows exist makes every per-test reset impossible), and the
  ledger outlives each test's tables, so read its rows **through this test's own keys**.
- **Charging before delivering something that cannot be taken back (`monetization/data-licensing`
  invoices, TASK-106j).** A postpaid seller (ads, partners) can let a decline stop the _next_ thing;
  a sale whose goods cannot be recalled (an anonymised table) must be **paid before it is made**.
  Key the bill on the **delivery period the goods already use** (`UNIQUE (licence_id, period)`), put
  "which periods are owed by now" in one pure contracts function (property-tested: distinct, overlapping
  the term, covering every instant so far, only growing), and let the act that delivers **raise and
  charge its own period** with the same conditional claim the hourly run uses, refusing
  `payment_pending` while a charge is in flight — a racing ask is told to wait, never charged twice.
  A negotiated price is the contract: cite no `fee_schedule` row (ADR-143's line). **Whoever accepts
  pays** — accepting a priced agreement needs a saved card and makes the acceptor the payer. The run's
  candidate query is the pure function's **last answer written in SQL** (`to_char(…, 'IYYY-"W"IW')` is
  the ISO week) so a fully-billed row never takes a batch slot. A new migration referencing a table
  another suite resets per test goes **down first and up last** in that suite's `beforeEach`.
- **New streams on an existing postpaid invoice, and a figure a third party may restate (`modules/ads`
  invoicing, TASK-106k).** When more things a business buys must be billed, put them **on the invoice
  that already carries the standing** (`past_due`, the candidate cache) rather than a second bill: one
  invoice per payer and currency with **parts each rounded down on its own** (`adInvoiceTotalOf`), a
  sum CHECK added `NOT VALID` so the previous release's rows are not re-read. Claim appended rows by
  line (`UNIQUE (send_id)`); claim a figure a vendor may **restate** by **difference** — lines per
  (invoice, day) whose sum is what was billed, the next invoice billing `reported − billed` — and
  carry a downward restatement as a credit **by not claiming** while the part's net is not positive,
  never as a refund. Property-test "billed equals reported once all is billed" over random restate/run
  histories. A line table that every sibling suite's `TRUNCATE … CASCADE` reaches gets **row** triggers
  only (no TRUNCATE trigger), and a suite that resets the referenced migration takes the new one down
  first and up last. Run a vendor ingest **before** the invoice that bills it.
- **A share derived from ledger rows, accrued beside the ledger (`commerce/brand-rev-share`, TASK-107i,
  ADR-171).** When a partner earns a cut of rows the ledger holds (a brand operator's share of JEIGER's
  fee), do not hang it on an event or a cursor: a charge settles hours after it is created and commits
  out of order, so `created_at`/`updated_at` cursors skip rows. Write **one entry per ledger row**
  (`UNIQUE (transaction_id)`) found by an **anti-join** ("rows in a final-enough status with no entry
  yet") — which only the ledger's owner may write, so the entries (and the payouts that claim them)
  live in `commerce`, and the module that knows the payee gives one fact through a `@Global()` port
  (`BRAND_OPERATORS`, injected `@Optional()`). Write the entry **whatever the answer** (unpriced = a
  zero entry) or the sweep asks again forever, price it **as of the row's own instant**, and never
  claim a zero entry. Reverse a partial return **cumulatively** —
  `floor(accrual × returned ÷ charge) − reversed so far`, in `bigint`, under the charge's advisory
  lock — so any order of refunds sums to the accrual exactly; property-test that over shuffled returns.
  A payee's money leaving is the **core's** ledger row (`brand_id` NULL), or the tenant's own revenue
  read counts its payouts as sales. Racing `Promise.all` sweeps rarely interleave the read and the
  write, so a lock mutation survived them: prove a lock with a **store subclass that sleeps after the
  read**. With every migration applied, `TRUNCATE transactions … CASCADE` reaches a dozen append-only
  logs — reset in a `SET session_replication_role = replica` session on one query runner, back to
  `origin` in `finally`.
- **Selling an engine to a third party, through a door of its own (`monetization/sdk`, TASK-107c,
  ADR-172).** When outsiders buy the **computation** rather than the data (the RPS judge, the ranking,
  the rating aggregate), do not widen the data API's owner/tier model to hold them: an application there
  _is_ a tier (scopes, field masks, overage, invoices), and one tier edit would let the buyer read the
  marketplace. Give the buyer its **own key table with its own visible prefix** (`jsk_` beside `jk_`, both
  ADR-054 secrets) so each gateway refuses the other's key **before any lookup**, and share only the
  helpers (`mintPrefixedSecret`, `credentialOf`, `addressAllowed`). Each engine is a **pure contracts
  function over the request body built on the function JEIGER itself runs** (`resolveCycle`,
  `rankCandidates`, `visibleAggregate`), with any `node:crypto` step **passed in** (`verify`) so the barrel
  stays browser-safe; the caller states every rule, JEIGER's own config is never read, and the engine
  service is constructed with **nothing injected** — a grep test holds it there. Property-test that the
  engine _is_ the product's (a forged reveal ≡ no pick; the ranking ≡ `rankCandidates` and ignores input
  order). Meter **after** the handler (interceptor) so a 400 from the pipe or the engine is never billed;
  the guard's rate unit is taken before the body is read, so it is spent — say so. A new `@Public()`
  POST family needs a `requires-sweep` **reason with its own assertion** (`licence-key`: every route of
  the controller is an `@SdkEngineRoute`) — count decorator **lines** (`/^\s+@X\(/gmu`), or the header
  comment that names the decorator is counted too. A freeze kept by two layers (the rollup's "already
  closed" check and the store's `WHERE status = 'open'`) needs a test that **writes through each layer
  alone**: the store mutation survived until the test wrote over a closed row directly.
- **Billing a metered month, a figure only the buyer knows, and a standing that stops a key
  (`monetization/sdk/billing`, TASK-107d, ADR-173).** When a licence is billed per period on usage
  another job rolls up, raise the period's bill **only once its usage is final** — no row still open,
  and either rolled up or with no daily row at all (a month with no calls is final and owes a flat
  fee) — or an invoice can snapshot a month the rollup has not finished. Put "which periods are owed"
  in a pure function over the **first activation and the end** (`activated_at` stamped once with
  `COALESCE`, `ended_at` on end; a reinstatement moves neither), and treat licences open when billing
  ships as activated **at the migration**, so no period before billing existed is invoiced. Price a
  usage bill on the **call count** with the partner's `fee_schedule` row (`api_overage`'s base: one
  row type gives a flat fee, a per-call price, a minimum and a ladder). A figure JEIGER cannot observe
  (a licensee's revenue) is **declared once per period** by a billing member and priced at once,
  capped at itself. A decline is a `billing_status` column the **gateway** reads straight after "in
  force" (402, unmetered) — never a key revocation or a licence state, so paying ends it. One table
  with a `kind` and `UNIQUE (licence, month, kind)` carries both bills through one claim, charge,
  reconcile and pay-by-hand path. A new constructor parameter on `PaymentIntentWebhookHandler` went
  into 20 positional constructions — append by matching parentheses (script in the task's log).
- **A provider whose keys are not real is "not configured", never a 500 (`commerce/stripe`, gifts, TASK-146).**
  `StripeClient` treats a key that is unset, a `.env.example` placeholder, or not shaped like
  `sk_`/`rk_` + `test`/`live` as absent at construction, and maps Stripe's 401/403
  (`StripeAuthenticationError`, `StripePermissionError`) to `StripeNotConfiguredError` at call
  time, so every charging route answers its own 503 rather than a provider fault. A route that
  must say so to a person maps it to a **typed 503** (`payments_unavailable`, the code dues,
  tickets and giving already use) through a send-specific mapper (`mapGiftSendError`), not the
  shared one other verbs of the module use: "nothing was charged" is true of a send and false
  of a payout. The reason does not survive the filter (q680), so the web words the **status** on
  that route and the form is a kept form. Prove it with the real `BillingService` +
  `StripeClient` over a key that is not one (refused at construction, so nothing reaches
  api.stripe.com) and assert zero ledger and zero gift rows; never test the 401 path with a
  well-formed key, which would call Stripe.
- **A business capability is bought by the business: the subject guard writes the plan holder (TASK-198b,
  ADR-176).** A controller with a `:businessId` or `:organizationId` parameter and a business-audience
  `@Requires()` carries `@WithBusinessCategoryContext()` / `@WithOrganizationContext()` at the class; the guard
  writes `request.planHolder` (the owner) from one read, and with `business_plan_holder` on, `can()` steps 4
  and 6 read `(owner, 'business')`. The route also needs `@RequiresPermission(…, { scopeParam })` on the same
  parameter (or a named service ownership check): `RequiresGuard` runs that `RolesGuard` check before the
  pipeline whenever the holder applies, because decorator order alone puts it after. A key a business route
  gates also goes in `BUSINESS_KEY_PERMISSIONS` with that route's permission, which is what
  `GET /me/can?businessId=` checks. `plan-holder-sweep.e2e.test.ts` fails on any of the three missing. Never
  promote `users.user_type` in a fixture to reach a business plan; turn the flag on (`openRestaurant`).
- **A group's or a network's capability is bought by its organizer: the same rule with `audience: 'organizer'`
  (TASK-217, ADR-177).** `:groupId` / `:networkId` controllers with an organizer-audience `@Requires()` carry
  `@WithGroupContext()` / `@WithNetworkContext()` (`group/organizer-context.guard.ts`, reading the
  `ORGANIZER_SUBJECTS` port, so `analytics` and `rsvp` controllers can carry them too), the scoped
  `@RequiresPermission`, and an entry in `GROUP_KEY_PERMISSIONS` / `NETWORK_KEY_PERMISSIONS`. Every
  `PlanHolder` names its audience; the resolver reads the holder only for a key sold to that audience, and
  only with that audience's switch on (`PLAN_HOLDER_FLAGS`). A new holder audience needs its own flag there
  and its own subject in the sweep, which picks a route's subject by the parameter that comes first in the path.
- **A placement added after inventory rows exist, and a page the server reads for itself (`modules/ads`,
  TASK-314).** A new `AD_PLACEMENTS` value needs three things beyond the list: a migration re-creating every
  `CHECK (… IN (${list(AD_PLACEMENTS)}))` (three tables) with the snapshot updated, a label in each console
  (`AD_PLACEMENT_LABELS`, `ads.placements.*` in both business message files), and an entry in
  `AD_PLACEMENTS_ADDED_LATER` so a stored `ads.inventory` row that predates it reads the placement as closed
  instead of failing the strict object and taking every placement down with it. A placement's own switch is its
  inventory entry (closed by default), so it needs no flag. When what may be served depends on **what the page
  is** (a listing's categories), the page sends only its id and the server reads the rest through the port it
  already injects; a category a client states is never the rule. Facts about a candidate's subject that the rule
  needs are read **once per cache build**, not per serve.
- **A sponsored place among things another module has already judged, charged for an act on the server
  (`modules/services` × `modules/ads`, TASK-322).** When a surface draws sponsored entries inside a list it
  decides itself (the businesses a quote request may go to), it hands the ad server that list
  (`onlySubjectIds`) so nothing it would not have offered is ever promoted, and labels what comes back. When
  the billable event is **not a browser click** but something the server does later (a lead delivered),
  remember the served unit on the server beside the thing it was shown for (`service_sponsored_offers`), and
  at the act ask `SPONSORED_CLICKS.record` — the same judge a reported click goes through — after checking the
  unit is still the one served for that subject. Never take the unit's id back from the client. Record the
  charge where the later credit is decided from (`service_sponsored_leads`), run it after the commit, and let
  no failure of it fail the act. A second new placement in one release means the first one's migration must
  leave it out of its "before" list by name, because both read the live catalogue.
- **A subscription that belongs to one listing, and a cache built on another cache (`entitlement/matrix`,
  `commerce/subscriptions`, TASK-324).** When something an account buys must apply to **one** of the things it
  owns, add a nullable subject column beside the buyer on both subscription tables (null = the account, as
  before) and split the "one live per plan" index in two partial ones — the account's, and one per subject
  **without the buyer in the key**, so a second member cannot buy the same add-on for the same listing. Every
  existing read of "the account's plans" then needs `subject IS NULL`, or the add-on leaks to everything the
  account owns: grep every `FROM user_subscriptions` (`activePlanIds`, `planInForce`, `findLive`,
  `lockPurchase`). The subject reaches the matrix on the `PlanHolder` the subject guard already writes. A
  merged cache entry (account plans + the listing's) is kept under the listing with a **digest of the account
  entry it was merged with**, read in one `MGET` beside it: dropping the account's key — the invalidation
  that already exists — makes every merged entry stale by construction, with no list of listings to delete
  and no new Redis command on the port. Anybody with the billing permission may cancel, so a purchase does
  not outlive its buyer leaving; the wire shape says "is it you who pays", never who. An entity column on a
  borrowed table goes in **one migration per owning table** and into every suite that hand-lists that
  table's migrations (twelve for `user_subscriptions`, seven for `billing_subscriptions`; five of them run
  migrations one `.up()` at a time rather than from a list).
- **A right that removes somebody else's sale, and a question a server asks about its own listing
  (`modules/ads` × `business/page`, TASK-326).** A paid right to _not_ be advertised against is one feature
  key asked of the module that owns the page (a method on the port the seller already injects), **after**
  the refusals that cost nothing and **not caught**: `AdServer.unitsFor` turns a throw into "serve nothing",
  which is the right failure for a page somebody paid to keep clear. A hand-built fake of a service the
  server calls must gain the new method, or every existing test of that path serves nothing for the wrong
  reason. When server code asks `can()` _as the owner about one listing_ (a public page, a serve), it names
  the listing on the context (`listingId`) — the plan holder is for a caller acting for a subject and waits
  on its switch, while a page asking about itself acts for nobody. Forgetting it means a per-listing add-on
  is honoured on the dashboard's routes and ignored on the page it was bought for.
- **A fee a person decides, charged to the card it was agreed beside (`commerce/reservation-fees`,
  `restaurant/reservation-fees`, TASK-330).** When a policy fixed an amount long ago and a person now chooses
  whether to take it, the decision is its own row (who, what, why) with **one standing answer per subject**
  by a partial unique index over the statuses that stand (`succeeded`, `pending`, `waived`) — a `failed`
  charge is kept and leaves the subject open. Judge with one pure contracts function for the read and the
  write, price and check the payee **before** the lock, write the decision and its audit row, commit, and
  only then touch the card; key the charge and the transfer by the decision's id. Charge **the card the
  terms were shown beside** (`PlatformChargeRequest.savedMethodId`), never the payer's default: a card since
  removed is `no_method`, recorded as a failure. A new stream follows `DonationFeeStream` exactly (catalogue,
  `SALE_TRANSACTION_TYPES`, `STREAM_PAYER_AUDIENCES`, `FEE_STREAM_CATALOGUE`, CHECK migration, snapshot) and
  needs **no** webhook wiring when an off-session charge is settled on the next read. Ship both the window
  and the rate unset. And grep the consumer copy for the promise the feature breaks ("will not charge
  you") on **every** client, the phone included.
- **A smaller limit inside a shared budget (`modules/ads/enterprise`, TASK-335).** When one buyer's budget is
  shared by several things it may be drawn as (a brand's locations under one contract line) and each needs
  its own limit, keep the shared counter as it is and add a **second counter per thing** under its own
  namespaced id (`loc:<campaign>:<location>`). Check it **before the draw** with one `MGET` over only the
  things that state a limit, by a pure contracts function, so the spent one is skipped and the rest still
  serve; then **count, never refuse**, at each place money is taken (the CPM reservation, the CPC click) —
  refusing there would need the shared counter given back. The limits are read once per candidate-cache
  build, and a failed read of either the limits or the counters serves everything: the shared budget still
  holds. The limits get their own read and write, never a field on a wire shape the phone parses strictly.
- **A state the installed phone cannot be told about, and a refund a buyer asks for (`commerce/vouchers`,
  TASK-338).** When a row needs a new state (a voucher held by a card dispute) and a client already in
  people's hands parses its status against a closed list, the state is a **column beside the status**
  (`vouchers.hold`) and reaches clients through a **read of its own** (`GET /me/vouchers/standing`); every
  act the state forbids answers a refusal reason the old client already words (`not_active`), and one
  helper (`holdOf`) reads the column so a fixture without it is "not held", never "held". A final value
  (`charged_back`) is written whatever order the webhooks arrive in and nothing reopens it. A buyer's
  claim on money no document makes automatic is a **request row** (one open per subject by a partial
  unique index) that an administrator answers; approving is the existing money path called with the
  request's id, which re-checks under the lock that this request is still the open one and marks it in the
  same transaction as the decision. Whether one may be asked is an **optional field of the existing rules
  row** — absent, closed — judged by one pure contracts function for the button and the route.
- **Money owed back by somebody already paid (`commerce/recoveries`, TASK-340).** When a charge is lost after
  its payee's share left, record the debt as its own row (`UNIQUE (charge, payout)`, so a redelivered
  dispute opens one), try the provider's **transfer reversal** keyed by the debt, and carry what is refused
  against the payee's later payouts with a pure oldest-first function. The offset must be **decided once
  per payout and recorded whatever the answer** (a decisions row, zero included): a retried transfer reuses
  its idempotency key, and the provider refuses the same key with a different amount. Take one advisory
  lock per payee around opening and offsetting. Inject the service `@Optional()` and last into every
  existing payout and webhook class, and make it never throw: a payout must go out whole rather than fail
  on a bookkeeping error. Find which payout paid a charge from columns the ledger already has (`gift_id`,
  a metadata key the seller wrote); a seller that pays many charges with one transfer cannot be traced
  this way and needs its own link first.
  **That link is said by the seller, never read from it (TASK-340, second part).** A seller outside the
  folder, or one that pools charges, calls `PAYEE_RECOVERIES.recordPaid(payout, lines)` once its transfer
  has gone, and the lines are kept only when they add up to exactly what the payout sent — a seller that
  cannot divide its transfer says nothing and is not recovered from. Every addition to a payout path sits
  outside the path's own transactions and cannot throw. A payout whose retry records a **new** ledger row
  (tickets) is decided once per the thing its Stripe key names, not per row. Guard "the debt took it all"
  with `held > 0`, or a zero payout stops reaching the provider. A refund recovers only when it returned
  the whole of what the payee was owed: a voucher's refund of its unredeemed part after a payout for the
  redeemed part owes nothing back, which is why a part refund is never recovered generically.
