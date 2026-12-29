---
paths:
  - 'apps/api/src/modules/business/**'
  - 'apps/api/src/modules/restaurant/**'
  - 'apps/api/src/modules/content/**'
  - 'apps/api/src/modules/search/**'
  - 'apps/api/src/modules/ai/**'
  - 'apps/api/src/modules/feed/**'
---

# Restaurants, business pages, Q&A, reviews, surveys, search and AI

Patterns learned while building these areas, moved verbatim from the root CLAUDE.md.
Loaded only when Claude works with files matching the paths above.

- **Two books over one room, and a hold that frees itself (`modules/restaurant`, TASK-081a).** When two
  features draw on **one scarce thing** (a restaurant's covers: reservations and P44's venue bookings), they
  take the **same advisory lock** and each counts the other under it — one lock key, one predicate, asserted
  in both directions and **mutation-checked** by removing it. A capacity rule about a _span_ is **peak
  concurrent occupancy**, not a sum of overlapping rows: an 18:00 and a 20:00 sitting both overlap a 19:00
  request without ever being in the room together; a sweep line in contracts, swept against the naive
  definition. The slots a page offers and the refusal a write gives are **one function** (`reservationSlots`
  is `reservationFit` over a date), so "offered" and "accepted" cannot drift — a property test says so for
  arbitrary bookings. A **temporary claim on inventory expires by being read**: `held` counts only while
  `hold_expires_at` is ahead, so the sweep is bookkeeping and a confirmation that finds it lapsed settles it,
  commits, and raises the refusal **outside** the transaction (P58). Terms a person agreed to are **copied
  onto the row** when they agree (the policy at confirmation), and a fee **no `MON-2` stream prices is
  recorded, never charged** (q537) — a card held through a commerce port is what lets a later prompt collect
  it. A **line of people** is one lock, a pure order, a head told **once** (`front_notified_at`), and a
  claim window timed out by a job carrying the `notified_at` that opened it; a bearer status link whose hash
  is all that is stored is **re-minted with every message**, so the newest SMS is the one that works (P77). A
  **model that quotes a number** is asked once, at the act, with **numbers only** in the prompt, bounded by
  its own timeout and clamped to the heuristic's ceiling — never on a public read, where a per-page-view cost
  is one nobody decided. A **device is not a person**: `@Public()` to the JWT guard, a token guard that is
  the whole of its authentication (waived `device` in the sweep, asserted by naming the guard), and the
  business's `can()` re-asked per request. And a **push deep link is a path**, never a variable holding a
  URL: `DeepLinkTemplateSchema` refuses the latter and the row is read as having no link at all — sixty-eight
  seeded rows from earlier prompts are in that state (q541).
- **A capability that is a rendering decision, and a timer whose key must change (`modules/business`
  page, TASK-082a).** When a plan sells **how a page looks** rather than what its owner may do, the
  entitlement is asked **service-side on the owner's plan** (`audience: 'business'` named explicitly, so
  q543's unpromoted account is not the blocker) and the projection simply **stops rendering** the
  columns — never clears them, so buying the plan again brings the logo back and the toggle is not
  destructive. A capability §29's matrix does not name gets **no new key**: the catalogued one whose
  audience already spans both surfaces does the job (`branding` = logo + CTA + slideshow on a listing,
  logo + website on a group), and a key the matrix does not list is a requirement nobody wrote. A
  permission's `gates` may only carry a key whose audience is exactly `['business']` — an
  organizer-reachable key passes step 5 for everyone, and `@RequiresPermission` says who while
  `@Requires` says whether the plan sells it. A **click stays on JEIGER**: a "custom CTA" is a label
  over the closed `BUSINESS_ACTIONS` set, never a URL, and it hides itself when the action it names is
  unavailable. **A delayed job's idempotency key must carry the instant it was scheduled for** —
  `QueueService.add` turns the key into BullMQ's `jobId` and BullMQ _silently ignores_ an `add` whose id
  exists, so keying on the row alone makes a reschedule a no-op with no error anywhere; keyed on both,
  the stale job finds a row that disagrees and does nothing, and removing it is hygiene. Two job names
  that can fall due together share **one `settle`** applying them in a fixed order under one lock, and
  the transition is **one conditional `UPDATE … RETURNING` in a CTE**, so a redelivery, a sweep and two
  workers reduce to "exactly one matched". A **sweep** is warranted where the failure is silent —
  nobody watches a screen for a post that never went live — and is bookkeeping calling the same method.
  A fan-out **reads** another module's list through a port (never a registry), pages it by **keyset**
  because an offset page over a table being written skips people, **throws** on a failed read, and sends
  **one trigger per page** — P60's per-recipient rule is about a sentence that differs per recipient.
  P50's "report with a second reader" **drops to just the enforcement listener** when the author is the
  subject: a queue on the business's own console would hand the accused the complaints. Two traps the
  gates caught and a reviewer would not: a CHECK saying `(status = 'published') = (published_at IS NOT
NULL)` refuses an _expired_ row that did go live, and a window measured against `published_at` refuses
  a post whose job ran late — measure against the instant the **author** chose. And a **backtick inside
  a template literal ends the string**, so SQL comments in a migration use `--`.
- **A capability §29 sells no tier of, and a model that must show its working (`modules/content/qa`,
  TASK-083a).** When a feature's _only_ per-category control is a closed list that refuses it
  (`CATEGORY_ELIGIBILITY_KEYS` is `TAX-4`'s five), **do not add a sixth feature key**: §29's matrix
  sells no tier, so the key would refuse every account at `can()`'s `plan` step rather than gate
  anything (q543, one prompt later). The feature owns its rule as a config row plus a pure contracts
  function that **restates the existing semantics** (`qaCategoryAllows` ≡ `evaluateCategoryEligibility`:
  empty is no rule, non-empty is an allow-list over the path, an unestablished path is refused), and
  **only the write asks it** — turning a category off must stop new content, not hide what people
  already wrote. Its flags then gate nothing, so per P82b the **service** asks them with `isOn()` and
  every mutating route is waived `universal`. A route whose gate is an `ai_prompts` row's own
  `feature_key` gets its own waiver reason (`ai-prompt`) with teeth: the controller must _say_ it runs
  through `AI_ENGINE`, so a route that stops running a prompt and keeps the waiver fails the sweep.
  **A grounded answer is only grounded if a citation resolves**: tag each source (`L1`, `R1` — never a
  uuid a model must retype), and refuse an answer whose citations name nothing supplied, because an
  invented source reads exactly like a real one; drop unknown tags but refuse an empty set, and collapse
  every other failure — off, unregistered, refused, too slow, prose — into the **one** `available:
false` a reader could act on. Send the model public text and nothing about a person, excerpt **per
  line** where the block's tail is its most answerable part (hours), and let a count of `0` switch a
  whole source off without switching the feature off. A label about who is talking is **derived per
  read** (`assignmentsAt`), never frozen on the row, and is the _role's_ catalogue label rather than a
  free-text job title the subject wrote. A report whose subject is the thing complained about has **no
  second reader** (P50's queue drops to the enforcement listener alone), and erasure **tombstones**
  rather than deletes wherever the row is the root of other people's words. Two things only a real
  database finds: a new entity absent from `ENTITIES` throws on the first `getRepository` while every
  boot test stays green, and a grounding half that was never excerpted — so **mutation-check the test
  that caught it** and make the fixture long enough to fail without the fix.
- **A vendor's query shape, an index whose mapping must change, and a floor that counts the wrong
  thing (`modules/search`, `modules/ai`, TASK-083b).** **Probe the engine before designing the
  feature**: a `knn` clause with the administrator's weights as boosts runs and does not blend, because
  BM25 is unbounded and a vector score is not — and three facts found on the cluster decided everything
  else. A `hybrid` query with **no** normalization pipeline returns its sub-queries _concatenated_, with
  sentinel scores and the same document twice, so the pipeline travels **inline with every query**
  rather than being a stored one somebody could delete; with **one** sub-query and `min_max` it scores
  everything `1.0`, so a zero-weighted blend must never reach that shape; and it **refuses `_score`
  beside any other sort**, so `search_after` is impossible and the cursor is an offset. A **second
  ordering of one query is a second ordering**: the mode goes into `fingerprintOf`, or flipping a
  setting mid-scroll resumes a stranger's ordering at this reader's position — and a cursor whose
  inputs cannot be reproduced **ends the scroll**, because resuming the other ordering is a lie about
  what is on screen and re-serving page one reads as a jump to the top. **A setting that shapes an
  index is not a setting that shapes a query**: a `dynamic: 'strict'` mapping _rejects the whole
  document_ over one unknown field, so turning a mapping switch on and running an in-place reindex does
  not fail to add the field — it stops indexing every row it touched. The rebuild that can change a
  mapping buys its alias swap back by **dual-writing through a second alias** (the marker lives in the
  store's own metadata, so there is nothing to keep in step), and closes its one cache race **by
  arithmetic** — wait twice the cache lifetime before walking, and prove it with **two service
  instances**, because one instance clears its own cache and would pass either way. A **non-idempotent
  job is `UnrecoverableError` on any failure**, which is how a job that cannot offer what
  `JeigerWorkerHost` retries for stays honest. **Every model call on a hot read path is cached by a
  normalised key, bounded by the _caller's_ own race, and degrades to what the platform did before** —
  and check the port actually offers that bound: `embed` takes no caller timeout while `transcribe`
  does. A call **§29 sells no tier of** names a `null` feature key (`AiGateKey`) rather than inventing
  one that would refuse everybody at `plan`; `null` skips `can()` and nothing else, and what replaces it
  is on the route where a reviewer sees it — a session and a bucket sized for a _vendor bill_. A waiver
  reason shared by sixty routes **cannot assert what is specific to one**, so assert it in the module's
  own test. **A refusal cached to stop a run asking again must be cleared by every caller that walks a
  corpus**, or one outage silences a pod for its lifetime. And a floor over an aggregate that carries
  no account id counts **searches, not searchers**: it is not k-anonymity, it cannot be without
  attributing a query to somebody, and saying so is the difference between a privacy rule and a
  privacy claim — the scrubber is the half no count can do.
- **A ranking a vendor computes, and a second contributor seam (`modules/search`, TASK-083c).** When the
  thing that decides an order runs **inside another system**, the formula does not go in
  `@jeiger/contracts` — `scoreMasonryCandidate` is there because `apps/api` and the admin preview both
  apply it, while a copy of a Lucene `function_score` could be applied to nothing and could only ever
  disagree with what decides. **Probe the engine before choosing the shape**, and five facts did: a decay
  function on a document **missing the field scores 1.0** (not zero, not excluded — so a listing with no
  address wins "near me"), the `exists` guard that fixes it only works while **some** function matches
  (`function_score` falls back to a neutral 1.0 otherwise, which is also what makes an always-matching
  `{weight: 1}` base the thing that turns `Σ` into `1 + Σ`), `field_value_factor` with `missing: 0` does
  **not** have that problem, a **filter-only query scores 0.0** (so a browse must **add** the terms where
  a text search **multiplies** by them — multiplying, because bounded terms added to unbounded BM25 is
  ADR-092's trap again), and `function_score` **cannot wrap** a `hybrid` but **can be** one of its
  sub-queries. A ranking **wraps**: it touches `_score` and never the result set, so every filter and the
  `search_after` cursor keep working. A **weight has no default and a scale does** — a weight is an
  invented ordering, a scale cannot change a result while its weight is zero — so the shipped state builds
  no wrapper at all and is byte for byte the query that ran before. A term the documents carry **no signal
  for** is left out of the `.strict()` schema and written up as an open question, because a lever that
  does nothing whatever it is set to is worse than a missing one. Anything **viewer-dependent enters the
  cursor's fingerprint** beside the mode, hashed — a reader who joins a group has changed their own
  ordering, and a cursor that listed their topics would be a shareable link disclosing them. The viewer
  input is a **second contributor registry** on the module (`ViewerAffinityRegistry` beside
  `SearchDocumentRegistry`), answering in the vocabulary the index actually carries, with a throwing
  contributor **left out** (`EventAttendanceRegistry`'s posture, not `GroupSignalRegistry`'s: less
  personalisation, never a failed search) — and a vocabulary nobody has bridged is not bridged by guessing.
- **A shelf whose name is a promise, and a relation the data cannot support (`modules/search/discovery`,
  TASK-083e).** When a document names a feature and states nothing about it, the work is mostly deciding
  what **not** to invent. A browse shelf is a **pool** and an **order**, and they must stay apart: the pool
  is a filter and is what the shelf's name promises ("new", "near", "popular"), the order is the
  administrator's weights applied _inside_ it — so turning `popularity` up cannot silently reorder Hot &
  New by popularity, which is exactly what pinning each shelf's own term at weight one would do the moment
  anybody tuned anything. A **filter-only query scores `0.0`**, so "no weights" cannot mean "no ordering
  clause" or the shelf comes back in document-id order: unweighted, it is a `random_score` seeded from
  `(shelf, region, day)` — `HOME-1`'s "random across businesses" generalised — and the fallback is chosen
  by asking whether the wrapper was **actually built** (`ranked !== pool`) rather than by re-deriving the
  condition, which is what catches "weights are set but every weighted term is unanswerable here". A seed
  carries the **shelf** (two shelves on one page must not visibly agree) and not the **viewer** (with
  nothing weighted there is no personalisation to express, and seeding on an account makes an
  unpersonalised shelf _look_ personal). A **second set of scales is two answers to one question**: "how
  far is nearby" already has one per market, so a new pool reads `ranking.scales`, and a second weights key
  reuses the **same schema object** rather than a copy of its fields, so a term refused in one place is
  refused in both for one reason. When the obvious implementation of a feature **requires data the platform
  deliberately does not keep** — "people also search for" over an aggregate with no account or session id —
  compute the honest neighbour from public rows (two phrases are related when their _results_ overlap),
  say so on the type, the route and the table's `COMMENT`, and let "it needs no erasure contributor" be the
  test of the claim rather than a convenience. A **ranked set is replaced whole in one transaction**, so a
  phrase that fell below the floor stops being answered. A shelf **has no cursor**: promising a position in
  an ordering that rotates daily and moves when a reader joins a group is a promise nothing can keep. A
  safety rule found to be **narrower than its description** (`scrubPii` misses a five-digit phone prefix,
  so `/search/suggest` has always published one) is **pinned by a test that fails when it is fixed** and
  raised as a question — not widened inside a prompt that owns one of its callers.
- **One finding two modules read, and three rules that ship differently (`modules/content/reviews`,
  TASK-085c).** When a module needs a judgement another module already made, read **the answer it
  already computed** rather than the row it wrote: `ReviewService.scanText` had the `PolicyScanResult`
  in hand, so `reviews.recommended` is decided from it — `trust` decides whether a **case** opens,
  `content` decides how its own row displays, and the per-day `ON CONFLICT DO NOTHING` that makes
  `trust_detections` a good queue record would have made a second edit look like a clean scan. A rule
  whose number decides **against** somebody ships with **no config row at all** (`moderation.thresholds`'
  posture, third sighting), and an unset key is read through a `try`/`catch` as "no rule", never as an
  outage; a rule that only **grants** may ship working numbers, and does, because both earlier badge
  engines do — with hysteresis, because a badge that flickers night to night is worse than none. **A
  person's decision outranks a machine's as a condition on the write** (`WHERE
recommendation_decided_by IS NULL`), never a read-then-write, and the _reason_ a machine turned
  somebody down goes on the **admin** response and the `AUTH-6` export but never the public one — a
  score beside a name is an accusation. A **pool and an order stay apart** (P83e again): the pool is
  what the feature's name promises, every weight ships zero, and with nothing weighted the pick is a
  **seeded draw reporting a null score**, so no console can claim a ranking nobody configured; the row
  stores the **key, never a copy**, has no cursor, and gains **no `region` parameter** that would always
  fall back. A registry-shaped engine reads what the account already holds through **one narrow read
  added to the port it already calls** (`EARNED_BADGES.heldAmong`) rather than a table of booleans
  `user_badges` already holds, and its population is _actors in the window_ **∪ _current holders_**, or
  nothing ever lapses. Two things only building it found: a `.strict()` wire schema **nobody had ever
  embedded** had required `updatedAt` since P22 while no mapper sent it (P51, fourth sighting), and a
  `@Global()` module must **export** a service before its own worker-only jobs module can inject it —
  `test/composition-roots.test.ts` is what says so.
- **Reading a document's columns literally, and a link that is the identity (`modules/restaurant/surveys`,
  TASK-085d).** When a feature map row gives a Business column that says only "View dashboard", that is a
  **screen you do not build**: the questions become a config row (`survey.template`, region-scoped, edited
  in Central Settings) and the obvious guess — a per-business editor with a table, a service and a gate —
  is a requirement nobody wrote. §29's matrix selling no tier means **no feature key** (a key no plan
  grants refuses everybody at `plan`, q543's fourth sighting): the capability is a flag whose `gates` list
  is empty, asked **in the service** (P82b) at the acts that decide something — the send and the venue's
  read — and **never on the route a guest already holds a link for**, because turning a capability off
  stops new sends rather than stranding somebody. A **mailed bearer link that is the whole identity**
  follows ADR-054 with one addition: **reading never spends it**, so a forged token is 404, an _expired_
  one still reads and says so, and only the answer is 409/409-family — re-checked under the row lock. A
  notification carrying such a token has **no push and no inbox channel**: the two things a push could
  carry are a token in an `inbox_items` row and a deep link to a signed-in page that often cannot exist.
  A **rule that decides what a survey asked** is frozen on the row at send (P67), so editing the template
  never re-tallies answers under questions nobody saw. **Two model calls run in the worker, never on a
  read path**, behind four switches of which three ship closed, told the words and the numbers and nothing
  about the person; a **summary quoting words nobody wrote is refused whole** (P85b's evidence rule applied
  to a paragraph). Figures are a pure contracts function, recomputed never incremented, **`null` rather
  than `0`** before anybody answers, with **no minimum cohort** when the figures are about the _business_
  rather than about people, and a commentless response counted **silent, not neutral**. A send is made
  idempotent by a **UNIQUE on the parent** rather than a lock; its delayed job carries the instant it was
  scheduled for (P82a); and an expiry that only makes a column agree rides an **existing** sweep rather
  than earning a cron. And a **vocabulary behind a CHECK must be its own constraint** in the plain
  `col IN (${list(X)})` form — `check-catalogues.test.ts` watches only that shape, so folding it into a
  compound rule silently leaves the catalogue unwatched. And **run the flow against a live
  `api-core`**, which is the third prompt running where that found something no gate could: the
  survey's expiry answered `410` with `"code": "internal_error"`, because `CODE_BY_STATUS` maps eight
  statuses and never had `GONE` — so every expired invitation, gift code, pay link and Q&A window has
  told its client the platform broke, since P19 (q628).
- **A floor over two books, and a link instead of a copy (`modules/restaurant/guest-manager`, TASK-097a).**
  When a thing's state depends on **time**, store what is **physically true now** and derive the rest: a table
  is `available`/`seated`/`cleaning`/`blocked`, and "reserved" is an assignment with a slot, never a status a
  job must flip. A row that points at another row's **slot** stores the **link only** and reads the slot, the
  party and "does it still stand" from the owner (`reservationWindows`, `acceptedWindows`), so every way a
  booking can end frees it with no hook; the one change a link cannot absorb (a booking that **moves**) drops
  the links in the mover's own transaction. When a new surface must **move another service's row in its
  transaction**, split that service's act into an in-transaction half (`applyHostAction`, `departIn`) and an
  after-commit half (`afterHostAction`, `afterDepart`), and have its own route call both — one code path, two
  callers. **Decide the refusal before anything moves**, so a rejected act needs no rollback to be honest and
  a fake store without rollback sees what PostgreSQL does. A new path that takes two existing locks **audits
  the order every path takes**: `confirm` held the row then the venue while `modify` held the venue then the
  row, and the fix is one order everywhere. A concurrency test must be mutation-checked against **every** lock
  that could be doing the work: removing the venue lock left the race green because the tables' `FOR UPDATE`
  was the real serialiser. A capability an **owner** buys but a **host** exercises is asked of the owner in
  the service, because `@Requires` resolves the caller's plans (q868); and "per location" cannot be sold while
  plans belong to accounts (q867) — record it, do not invent a scoped subscription.
- **A book that is already a guestbook, a thread keyed by what was texted, and automation through the manual
  act (`modules/restaurant/guest-manager`, TASK-097b).** When a feature asks for a list of people the module
  **already records** (the guests its bookings and line have seen), the list is a **projection of those rows**
  keyed exactly as the existing record keys them, and a new table holds **only what was added** (tags, a note),
  created on first write — no hook in every path that can create a guest. An internal key that is also an
  account lookup key (a blind index) **never reaches the wire**: give out a business-scoped digest computed
  identically in TypeScript and in SQL (`guestIdOf` / `GUEST_ID_SQL`), and hold the two to each other in the
  integration suite (a one-character mutation failed five tests). A **message thread is keyed by the subject
  the number belongs to**, not by a person; a provider callback belongs to the module that owns the provider,
  which **dispatches to a registry** the meaning's owner registers with (`InboundSmsRegistry`), verified with
  the SDK's own validator against a **configured** URL (the request's host is not what was signed), and made
  idempotent by a unique provider id. Write the row, then queue the send, and **delete the row when the queue
  refuses** — a thread must not show a text that never went. When the platform **automates a person's act**
  (auto-remove of a no-show), run it through that act's in-transaction half (`applyHostAction`) with a
  `system` actor so fees, notices and events cannot drift, only where a business opted in, and re-ask the
  owner's add-on each run. Free text in an SMS template is `{{{body}}}` — Handlebars escapes `&` and `'` for a
  channel that is not HTML — and only a render through the real engine proves it. Two rows **created at the
  same instant** order by a random id: a test about places in a line must stagger its clock (it failed two
  runs in five before it did). And a new route on a device's door re-asks the device's `can()` like every
  other, **mutation-checked**, because a guard added per route is the one a new route forgets.
- **A model that writes a draft, a price a server parses, and a commission that is only an attribution
  (`modules/restaurant/menus`, `ordering`, TASK-098a).** When a model **reads a document into records**
  (a photographed menu), it writes a **draft row** a person reviews and applies — never the records
  themselves — and the apply takes the **same `.strict()` schema** back, so an edit cannot produce a shape
  the import could not; apply locks the draft row, so two reviewers make one menu. Ask the model for a
  **number as printed** and parse it on the server with a pure contracts function that refuses what is
  ambiguous (a range, a thousands separator, too many decimals) rather than guessing — a price a thousand
  times too high reads exactly like a real one. A model's word that matches no catalogued key is **kept
  aside and shown**, never stored. The photograph is a **derived variant** through `MEDIA_PIXELS`, owned
  by the business, and the prompt **ships unregistered**. A capability an owner buys is asked of the
  **owner** in the service (q868) before any byte is read, and finishing a reading already paid for asks no
  plan. A vocabulary an administrator must write (dietary marks) is **read from the taxonomy group** at every
  write, not invented as a list. When JEIGER **earns on somebody else's sale**, the claim is an
  **attribution**: a tap writes a referral (surface, never person — a `beacon`), a provider's **signed**
  callback names it back, and only a referral that is that provider's and inside a config window earns.
  Record it through `LEDGER` as its own non-sale type (`order`: no money moved through JEIGER, so it is no
  part of GMV) with `status: 'pending'`, **ledger first** because the ledger is idempotent on
  `(provider, providerRef)` and the provider's redelivery then repairs a crash between the two writes; a
  cancellation **cancels** a pending claim and reverses only a settled one. A registry whose only shippable
  adapter reports nothing (`direct`) is honest: a commission computed from a guessed provider API is not.
  Verify callbacks through a **registered** adapter even after the platform stops offering it, or taps
  already sent there silently stop earning. And a **mutation check found a test that could not fail**: a
  "wrong provider" case built its referral in a second harness, so the referral was simply missing —
  build every case in the store under test.
- **A conversation a vendor drives, a model that only proposes, and a clock that erases (`modules/ai/receptionist`,
  TASK-099a).** When a third party calls back step by step (a phone call's webhooks), make the flow a **pure
  contracts machine** from `(stored state, event)` to **provider-neutral actions** plus effects, store the state
  on the row between callbacks, and let an adapter render the actions (TeXML since TASK-111) — every transition is then a unit
  test with no network, and a second vendor is a renderer. A model inside that flow **proposes one of a closed
  set of actions** in a `.strict()` schema and the machine decides what it means given what the business has
  (no transfer number → a message; an unknown link or skill → "can't do that") — every model failure, including
  one that never answers (race it, `QaRagService`'s idiom), becomes a spoken fallback, never silence. A second
  callback for the same step is lost with `WHERE version = <read>` and answered with what the winner stored; a
  redelivered first callback finds its row by a unique provider id and gets the stored answer again. A
  capability sold to the owner is asked of the owner **per call**, not per configuration, so a lapse stops the
  next call. What another module lets the flow _do_ is a **skill registry** on the global owner (the
  `BroadcastAudienceRegistry` shape) whose `run` validates the model's input as untrusted. A vendor's copy of
  something personal (a recording) is **deleted at the vendor** by the retention sweep and only then marked;
  a vendor that cannot answer leaves the row for the next run. Webhook URLs are **rebuilt from configuration**
  plus the request's own query string, and a recording is fetched **by its id**, never from a URL a webhook
  carried. Mock the model through the **real `AiService`** with a scripted provider so the test reads what the
  vendor was sent (the listing's words, the FAQ shortlist, never the caller's number).
- **A conversational front door onto rules that already exist (`modules/restaurant/host`, TASK-099b).** When
  another channel (a phone call) must do what a guest already does on a page, each capability is a **skill
  that calls the guest's own service method**, never a second implementation — so the phone is refused by
  the same rules, lands in the same book and sends the same notices; split the existing method's
  **in-transaction half** out (`moveIn`, `cancelIn`) so the new path reuses it rather than copying it. A
  person with **no account** is keyed by what the channel proves (the caller's number's blind index): the
  account's caps become that key's caps at this venue under an advisory lock on it, and a **destructive act
  needs two factors** the channel cannot forge together (the confirmation code **and** the number) — either
  alone is the same "not found". The act the channel runs **before** the conversation's version check can be
  redelivered, so it is **idempotent on its own facts** (same number, start and party → the booking it has).
  **Offer what the owner's capability allows; speak what the state refuses**: availability is the flag and
  the plan, while a closed line or a full room is a refusal the caller hears with the nearest alternative, and
  the call carries on. A channel with **no request context** evaluates flags with what the subject knows (the
  listing's country), and a flag targeted by a dimension it cannot answer is then off for it — write that
  down. Spoken copy is a **config phrase book** resolved like the channel's own (`phraseFromBook`); a name a
  person says is matched by **word sets** (articles dropped, plurals singular, one side's words inside the
  other's) and two fits are **no answer** — "I couldn't find it" beats the wrong dish in an allergy question.
  A mutation check found a **vacuous assertion**: "the model is never asked" passed with the guard removed
  because the fake engine was disabled; switch the thing on so the claim depends on the code.
- **A parent over listings that reuses the ladder, and a bulk file that writes through the services
  (`modules/business/organizations`, TASK-101a).** When a hierarchy must give people power over many children
  (a brand over its locations), do not invent a second set of roles or copy grants onto each child: add the
  child's role scope to `PARENT_ROLE_SCOPES` and register a **scope-parent contributor** that names the parents
  only while the link is live (`active` location, `active` organization). §38's ladder, its module narrowing and
  every route asking a verb at a listing then follow with no edit, and a suspension or a removal ends the reach
  on the next request with no grant touched — the reach test was mutation-checked by reverting the scope list
  (6 of 9 red). A grant may name a **sub-group** (a location group) the same way, because the contributor returns
  its id too; deleting the sub-group revokes the grants made at it, so no row outlives its scope. Joining hands
  the parent's team the child's verbs, so the **child's own team must consent** (`team.manage` asked at the
  child in the service, the route asking it at the parent). A **bulk update is two acts**: a dry run that writes
  nothing (a pure contracts parser over a **closed column catalogue** — an unknown header refuses the file, a
  misspelt column must not "succeed" by changing nothing — then the server's half: the location is the parent's,
  the importer may edit **that** child through `RbacService.can`, and the plan cells the single routes'
  `@Requires` ask), and an apply under the import's row lock that **re-checks each row and writes through the
  child's own services** section by section, recording a refused section in the service's words. Mutation
  checks found what a reader would miss: the apply's "still a location?" re-check was redundant with the
  permission check for a parent-only importer, so the test needed an importer who also holds the child
  outright. A refusal message is never an internal error's text — map known rejections, log the rest.
  A URL column for media is a server-side fetch of whatever a spreadsheet names: leave photos to the upload
  pipeline and say so (q960). A CSV parser is twenty lines in contracts, property-tested as `toCsv`'s inverse,
  rather than a dependency.
- **An engine that decides for a parent with nobody signed in, a feed through an existing pipe, and a parent
  subject derived in one place (`modules/business/organizations/routing`, TASK-101b).** When a rule set must
  act on another module's events (leads from services, the receptionist, the inbox), make the decision a
  **pure contracts function** over facts the server establishes, with a **required fallback** and an end
  state that is the platform's old behaviour (`location_team`), so "every lead gets one decision" is a
  property test rather than a hope; a dimension the event cannot answer **does not match**. Facts another
  module owns arrive through a **registry it registers into** (the owner already depends on you, so you
  cannot import it), and the listener runs **only in the root that builds those owners** — a consumer group
  is shared by class across processes, so a copy in the indexer would decide without the facts. Ask the
  plan of the **founder** (nobody is signed in), ask each named person's permission **at the child, before
  the lock**, and let a UNIQUE key on the source be "once"; anything stateful (a round-robin cursor) moves
  **only when the insert happened** — a mutation check found the early "already routed?" read hid that, so
  the test must force the race window (make the early read miss). A test that changes the rule's match is
  not a test of eligibility: name a person whose grant does not reach a listing the rule matches. A
  **second owner of an existing pipe** (organization-owned webhooks) is a column, a CHECK pairing it with the
  type, an owner key matched on its own column and a lock key naming the type; reach is resolved **at the
  act** through a port (`activeOrganizationOf` at fan-out), never copied onto rows. A parent subject whose
  children's metrics are all **flows at one child** (a listing is in one organization at a time) is derived
  from the children's facts **before every bucket write** in one service, with the membership of that
  bucket; ADR-137's per-source tagging is for parents over **people**, where a sum double counts.
- **A role test drives the entry point, and a schema put belongs to the migration (`modules/search`,
  TASK-108n).** A least-privilege role is proved by running the **outermost caller** a deployable runs
  (`IndexerProcessor.process` for the console's job, the boot hook) as a user holding exactly the role
  from the values file — never an inner method after a privileged setup step, which is how TASK-108k's
  suite passed while every console reindex and every indexer boot was refused
  `indices:admin/index_template/put`. Build the privileged half from **its own** role in the same file
  (`jeiger_api`), not `admin`. A write that shapes the store (an index template) is the **migration
  job's alone**; anything a runtime pod creates carries its settings and mappings **in the create
  request** (`createMissing`, like `createBuildTarget`), so it is mapped whether or not the template is
  there or current. Mutation-check by putting the old call back: the boot mutation reproduced
  staging's log line word for word.
- **Per-type details on a row many suites load, and one rule both sides apply (`business/products` types and
  specs, TASK-292).** A column added to a table whose entity a dozen suites load against **hand-listed
  migrations** (`products`) is read and written by its own raw-SQL store (`ProductTypeStore`), not mapped on
  the entity, so those suites keep their schema. Per-type answers are a key/value table (`product_spec_values`,
  `jsonb` per field, `ON DELETE CASCADE` with the row) validated by **one pure contracts rule**
  (`validateSpecValues`) the form and the service share: `spec_invalid` at `specs.<key>` on every write,
  `spec_required` only when the write leaves the row live, so a draft saves half-filled. Plan the write (type
  offered for the category or its root, values checked) **before** the transaction and apply it inside, and
  answer refusals as a 422 with `details.fieldErrors` (`field`), which the dashboard merges through
  `detailFieldErrorsOf` (`apiFailureWithDetails`).
- **Children that set their parent's price, and a sale that reads the child (`business/products` variants,
  TASK-294).** When child rows decide what every existing reader of the parent sees (combinations deciding a
  product's price and stock), keep the parent's columns as the **derived summary written in the same
  transaction** (`fromPriceMinor`, `stockStatusOfVariants` in contracts), so masonry, search, events and quotes
  keep working unchanged; recompute on any write that could disagree with it (an edit of the parent's own price).
  An edit of the children's **generator** (the axes) is reconciled by one pure rule (`reconcileVariants`): a child
  whose key still exists keeps its row and id, the rest are **archived, never deleted** (a gift names them), a
  returning key brings its archived row back — which is also what keeps `UNIQUE (parent, key)` from refusing it.
  A sale in another module reads the child through the **service port it already holds** (`ProductService.saleVariant`
  returning a closed union: `none | required | unavailable | variant`), never the table; the seller maps the union to
  its own refusals and stores the child's id and label on its row by name (raw SQL), so its entity and the suites
  that hand-list its migrations are unchanged. A choice a public page makes is **the address** (`?variant=`):
  pickers are links, the server draws the chosen child's price and photo, and an option no buyable child goes
  through is disabled with a sentence.
- **A reviewed record that gates publishing, its private evidence, and a daily sweep (`business/products` permits,
  TASK-295).** A precondition an administrator must approve (a permit) is its own row per level (`business_permits`,
  `product_permits`) with `reviewing → approved | rejected` and the owner's `cancelled`, every move one conditional
  `UPDATE … WHERE status = ANY(from)` in a CTE (two reviewers, or a review and a withdrawal, reduce to one winner), and
  **one pure contracts rule** (`permitBlocks`) that the publish refusal (422 `permit_required` with `missing`/`expired`),
  the dashboard's section and the sweep all ask. Evidence files are a **private media owner type** owned by the parent
  that exists before the row (`permit` → the business), checked at filing through `MEDIA_EVIDENCE.describe` (owner,
  kind, not rejected) and shown only through `reviewUrls` on the owner's and the reviewer's reads — a public read is a
  separate projection with no field that could carry one. When enforcement must move rows **through the service that
  asks the rule** (`ProductService.setStatus` → `ProductPermitService.assertPublishable`), put the mover in a third
  service (`PermitEnforcementService`) or DI cycles. A daily pass that needs no queue of its own rides the queue its
  module's worker already drains **as a named job** (`product-permit-sweep` on `product-stats`, the processor
  dispatching on `job.name`) with a cron config row and a boot-time `upsertJobScheduler` provider in the worker-only
  list — no new queue name, Helm list or KEDA trigger. A `date` column is read as `to_char(…, 'YYYY-MM-DD')`, never
  through the driver's `Date` at local midnight, and "valid through" is `expires_on >= today` on the UTC day.
- **A second surface for a button another surface already decides (`business/products` services, TASK-296).**
  When a product page must offer what the listing's action row offers (Book on a service), the API's product
  read carries the decision **by the listing's own contracts rule**, resolved through the owning service —
  `BusinessService.declaredAttributeKeys` runs `declaredAttributeKeys` over the listing's answers, and
  `booking.takesAppointments` is `appointments` among them, exactly `resolveBusinessActions`' Book — never a
  second rule and never a read of another module's settings (the book page keeps asking the appointment mode,
  the listing's second gate, q530). A kind that changes which columns a row may hold (a service: terms, no unit
  price) is decided in the **same plan** as the type: refuse the other kind's input by name
  (`not_for_services`), clear it when the kind changes (read the old type only when the type changes), carry
  stored terms across two types of the same kind, and judge stored terms again when a write moves the column
  they are relative to (the price under a range's maximum).
- **A badge that stands on dated rows, and the renewal that cleared it (`business/verification`, TASK-327).**
  When a badge column is earned by rows that expire, the expiry statement clears the column only when **no
  other approved, unexpired row of that kind** stands behind it: a renewed licence holds two approved rows for
  a while, and the old one lapsing used to take the badge the new one had earned. In one statement the rows
  being expired are still `approved` in its snapshot, so exclude them **by their own date**, not by status,
  and return which expiries took a badge with them so only those are announced. Something that happens to a
  row with nobody deciding (expiry, a warning before it) needs a **scheduled job** — an admin "run now" route
  alone means it happens when somebody remembers — and can ride the module's existing daily job behind its own
  `try`, each notice keyed by the row. Fields only one kind of a shared row has go in **their own table keyed
  by the row**, so the suites that borrow the shared table learn no column. A rule that would close a free
  capability the day it ships (a paid right no plan grants yet) ships as a switch that is **off**. Tightening
  what a submit route accepts breaks every existing caller and test at once: keep the wire optional, put the
  strict rule in the form's own contracts function, and check evidence ownership with the lookup the module
  already injects.
