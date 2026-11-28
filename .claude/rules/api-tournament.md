---
paths:
  - 'apps/api/src/modules/tournament/**'
  - 'packages/contracts/src/tournament-*.ts'
---

# Tournaments: rulesets, gating with a completion grant, admission under a lock, draws

Patterns from TASK-244b (PDD §8.14, ADR-182). Loaded only for the paths above.

- **A premium capability that must outlive a lapsed plan (`TournamentGate`, q1358).** Drafting and
  publishing carry `@Requires('tournament.create')` (publish spends `tournaments.per_month` on the
  route and asks `tournament.create` in the service). The acts that **run** something already
  published carry no `@Requires()`: `assertMayRun` asks `can('tournament.create')` and lets
  **only a `plan` refusal** through when the row holds `completion_grant_at` (written at publish);
  a flag, geo, mode or role refusal still refuses. Cancelling asks ownership alone. Waive those
  routes `universal` in `requires-sweep.e2e.test.ts` with the reason, and never let the grant cover
  publishing, a new division or a fee.
- **Rules as versioned rows, snapshotted (q1353).** A ruleset's `settings` must parse with the
  sport's strict schema (`TournamentRulesetSettingsSchema`); a published row is frozen by a trigger
  that allows only `published → retired` and erasure nulling `created_by`; a change is a new
  version under the same key. A tournament copies the settings into `ruleset_snapshot` at publish
  and every later rule reads the snapshot, never the ruleset row. A new sport is a schema in
  `tournament-rulesets.ts`, an entry in `TOURNAMENT_SPORT_FLAGS` and a flag `tournaments_<sport>`.
- **Capacity is a sum, so it is counted under the division's advisory lock**
  (`divisionLockKey`), after a pure settle pass (`settleDivision`) that lapses doubles invitations
  and waitlist offers past their deadline and offers freed places to complete waitlisted entries —
  deadlines are settled by being touched, no job is the guarantee. Registrations hold the
  tournament row `FOR SHARE` (so they overlap and only the advisory lock serialises the count);
  organizer moves hold it `FOR UPDATE`.
- **Every admission and status write is a conditional `UPDATE` from the states the contracts
  tables allow** (`canTransition(TOURNAMENT_TRANSITIONS | ADMISSION_TRANSITIONS, …)`), so a racing
  second answer moves nothing. A draw is written once at the lock from the engine's output
  (`planDivisionDraw`); a bye is never a match, and the draw seed is written onto each entry.
- **Money per member, decided under the lock, moved after the commit (TASK-244c).** A paid entry
  is one **share per member** (`tournament_entry_payments`), terms frozen when it opens, and the
  entry's `payment` is an aggregate moved only where `TOURNAMENT_PAYMENT_TRANSITIONS` allows
  (`followShares`). Anything that stops an entry standing — a lapse in `settleDivision`
  (`lapsedPayments`), a withdrawal, a cancellation, an erasure — **decides** its shares in the same
  transaction (`TournamentAdmissionService.closeEntry`: unpaid → `failed`, paid →
  `refund_pending` with the amount, `closed_at` set) and answers the card shares to refund; the
  caller makes those refunds **after the commit** through the seller port, and the sweep retries
  any that failed and decides shares nobody decided (`undecidedPayments`). Money that arrives is
  applied under the division lock: honoured while the entry still holds its place, refunded in
  full otherwise (`failed → pending → paid → refund_pending` is the machine's own path). A share
  finds its charge through `tournament_entry_payment_attempts` (every attempt), because the
  ledger's `Transaction` carries no metadata. A refusal raised after a settle pass inside the
  transaction is **returned and thrown after the commit**, so the lapse it wrote stands.
  TASK-244h: a deadline that a payment extends only ever moves **out**
  (`extendPaymentDue`, `GREATEST`), capped by a modelled instant (the start); a fee the platform
  is owed on money that never passed it (offline) is a **bill written once per tournament by one
  `INSERT … SELECT`** (`UNIQUE (tournament_id)`, a `none` row at 0 so the sweep never asks
  again), charged off-session through the seller port under a **claim lease**
  (`claimed_until`) shared by the sweep and the payer's "pay now", and its standing is a column
  (`past_due` while any bill is `failed`) asked only by the act that begins something (publish),
  never by the run routes.
- **Append-only logs that erasure may touch once.** `tournament_results` and `tournament_audit`
  refuse UPDATE and DELETE by trigger except an UPDATE that only nulls `actor_user_id`; the erasure
  contributor detaches entries and members (`Former player`), withdraws entries before the draw,
  cancels and detaches organized tournaments, and deletes staff rows.
- **Notices decided in the transaction, sent after it (TASK-244i, q1368).** A service collects
  `TournamentNotice`s (ids only, plus what exists nowhere else — an emailed token, a cancel's
  reason) while it decides, including each settle pass's `offered` entries (`absorb`), and calls
  `TournamentNotifier.send` **after the commit**; the notifier re-reads the committed rows and keys
  each trigger on its subject (and its deadline where a later one is a new notice), and never
  throws into the request. A new trigger is a catalogue key, `en` copy in `tournament-copy.ts` and a
  notice kind — never a `trigger()` call inside a transaction.
- **A bearer invitation to somebody with no account (TASK-244i, q1366).** The row is created with
  `user_id` NULL, the token's SHA-256 under a partial unique index and the address sealed through
  `CONTACT_VAULT`; every statement that ends the invitation (`answerMember`, `claimMember`, erasure)
  nulls the token and the address in the same `UPDATE`, so a link works once and an address lives
  only as long as the invitation. The claim binds the account first and then reuses the account
  path (`answerPartner`), so there is one acceptance rule.
- **Results that move a bracket (TASK-244d, q1370).** Every match write takes the division's
  advisory lock (`matchesLockKey`) — two last pool results racing must not both miss seeding the
  knockout — then the match `FOR UPDATE`, and moves it by a conditional `UPDATE` on status **and
  `version`** (`TournamentMatchStore.updateMatch`), appending a `tournament_results` row (director
  acts also a `tournament_audit` row). **Seats are planned, never incremented**: after anything is
  final, `planSeats` recomputes every bracket match's entries from its sources over **final** results
  only, and only unstarted matches (`unassigned`, `scheduled`) are re-seated — so a dispute holds its
  dependents for free. A **correction** compares the plan with and without the new result: a change
  that reaches a started match is recorded, flags the match (`ruling_required_at`), moves nothing and
  answers 409 `ruling_required` **after the commit**; a director upholds (started matches stand,
  named in the audit) or rejects. The match's accepted result lives on the row (`winner_side`,
  `outcome`, `games`); the log says how it got there. A self-confirming deadline is a delayed job
  keyed on the match **and the result row**, the sweep, and the first read that finds it overdue.
- **A schedule is checked across the whole tournament (TASK-244d).** Players are accounts, not
  entries, so `scheduleProblems` is fed every scheduled match of every division under the tournament's
  schedule lock (`scheduleLockKey`): overlap, rest, court (`courtKey`) and stage order
  (`feederMatchIds`), and a batch is refused whole. A match is `scheduled` only with both entries, a
  court and a time; a change bumps `schedule_version`, which keys its notice. New wire fields go in a
  **new** strict view (`TournamentMatchDetailView`) rather than widening one clients already parse
  strictly (`TournamentMatchView` in the public draw).
- **An administrator's act on somebody else's row reuses the owner's path (q1371).** The admin cancel
  is `cancelWith` with a different row loader (no ownership check) and a hook that writes the
  `admin_audit` row in the same transaction — never a second cancel that could refund differently.
- **A sport is rows of two numbers, a reading and a counting (TASK-245, q1372–q1377).** Every sport
  reports a match as `{a, b}` rows (a tennis set in games, a match tiebreak in points), so a new
  sport changes no wire, column or score form: its validator is a `rowProblem` over the shared
  best-of reading (`validateBestOf` in `tournament-rulesets.ts`), `validateMatchReport` and
  `maxMatchRows` gain a `case`, and a sport whose rows are not what standings count gives
  `standingGamesFor` a branch (the API passes it to `poolResultsOf`/`planSeats` — never rank raw
  rows). A governing body's ranking is **criteria in the builder**, not a second ranker: add values
  to `TIEBREAK_CRITERIA` (scoped to the tied group where the body says so), a `standingExplanation`
  line and the web's `explanation.*` copy (en/es). **Never seed a row the release before cannot
  parse**: a new sport's preset ruleset is seeded one release after its schema ships (the old
  release lists every ruleset through its own strict union). Draw engines the API does not store
  yet (`tournament-team-ties.ts`) are pure and property-tested first, wired later.
- **A second bracket in one stage, and a match that may not be needed (TASK-245a, q1375, q1378).**
  Double elimination is **one stage** whose matches carry a nullable `bracket` column (in the
  position key with `COALESCE`) and whose winner/loser sources carry an **optional** `bracket`:
  everything that already existed keeps NULL/absent, so the release before writes and parses it
  unchanged, and every planner keys a position on `(bracket, round, slot)`. A match played only on
  a condition (the grand-final reset) is **planned**, not toggled: `planSeats` answers it
  needed / not / unknown, `seatChanges` emits `reset: 'void' | 'reopen'`, and `advance` applies it
  under the lock like any re-seat — so a correction re-opens or voids it for free, and one that
  would void a started reset is a started change asking for a ruling. A new field on a strict wire
  view clients already parse is **optional and omitted when it has its old meaning** (`bracket`,
  `grandFinalReset`, `seeding: standard` never stored), so an older app still parses every row
  that does not use it. A lot the organizer must not predict is seeded with a **fresh random value
  stored with the draw** (`tournament_stages.settings.lotSeed`), never an id known before the lock.
- **A team is members with roles, and a schedule reads its rules (TASK-246, q1381–q1385).** A roster
  is `tournament_entry_members` rows (`player`, `coach`) beside the captain, invited by account and
  answered by the invitee; its bounds are ruleset numbers (`teamRulesOf`) counted by the pure
  `rosterProblem` over accepted members and **open** invitations under the division's advisory lock.
  A roster invitation **never moves admission** — `settleDivision` lapses partner invitations only and
  a waitlisted team is offered without waiting on its roster — and a role that may sit on several
  entries (a coach) is left out of `isEnteredInDivision`, `myDivisionEntry` and scoring. Every
  scheduling number is **read, never coded**: rest and per-day caps from the frozen snapshot
  (`scheduleRulesOf`, `null` = the platform key / no cap), shared floors from the tournament's
  `court_groups`, the day from the tournament's zone (`ScheduleConstraints.dayOf`). A **commitment is an
  entry id on the slot** (`ScheduleSlot.entries`, `workEntryId`), checked in the same whole-tournament
  pass both ways, so "the work team never plays then" holds whichever match is moved first. New slot
  fields and wire fields are **optional** (`entries`, `coaches`, `workEntryId`; `workEntry` omitted
  when none), so older callers and apps keep compiling and parsing.
- **A sport with no matches is an aggregate division of cards (TASK-247, q1387–q1395).** Golf and bowling
  draw **no stage** (`aggregate` format; the match sports' schemas offer `TOURNAMENT_MATCH_FORMATS` only, so
  a ruleset can never pair a match sport with it): every confirmed entry keeps one **card per round**
  (`tournament_scorecards`, scores `NULL` = not entered) and the leaderboards are **pure engines computed on
  read** from the frozen snapshot, never stored. A number a governing body issues (a Handicap Index, a book
  average) is **entered** on the card with its source and is never computed; its arithmetic runs on exact
  integers (index and rating in tenths, `CH × 1130`) and rounds once, where the rulebook rounds. A card is
  written from the **version read** (`version = 0` takes the row a start list made; a lost race answers 409
  `scorecard_stale`) under the division's `scorecardsLockKey`, audited. Something that looks like a match but
  carries what the match wire cannot (300-pin games plus handicap, a roll-off winner — a stepladder) is **its
  own row with a pure state machine** (`stepladderState`), not a match the strict `GameScore` wire would have
  to widen for older apps. When the port another module owns cannot model the subject (the tee sheet sells
  to an event's venue booking; a tournament has none), keep the allocation pure in the tournament module and
  record the port integration as a question and a follow-up, rather than bending the other module.
- **A pairing with a promise is a matching with a look-ahead, and a queued write is answered by the state it meets
  (TASK-248, q1396–q1402).** "Never X while another way exists" is not a greedy rule's to keep: guide the greedy
  pass by an **exact count** (`maximumMatchingSize`, Edmonds' blossom) and take, at each step, the first
  preferred choice that keeps the optimum reachable (`pairFewestRepeats`) — then the promise is a theorem, and
  the test is a fast-check property against **brute force on small n**, never a few hand-picked rounds. Swiss
  and rotating partners share it; any later "fewest repeats" (opponents, courts) should too. A format that is
  **paired later** draws an empty stage at the lock and writes each round's matches with **seed sources** under
  `matchesLockKey`, so `planSeats` never moves them and a result and a pairing cannot interleave; the stage's
  progress (`roundsPaired`, byes) is its `settings` jsonb, and `advance` must not call such a stage complete
  while rounds are left. A **queued write from a client that was offline** carries a client id (idempotency),
  what it saw (entries, the latest result id — the row's `version` is on no wire a strict client parses, so
  never widen a view to carry it), and is judged **under the row's lock against the state it meets**
  (`offlineScoreVerdict`): apply through the normal path in the same transaction, recognise the same result,
  or keep a conflict for a person — never overwrite; a refusal rolls back so the id stays free. A link into
  another module's table (`venue_leagues`) is an id with **no foreign key**, checked through a narrow
  read-only port the owner exports and injected `@Optional()`, refusing when absent rather than guessing.
- **A rulebook's allowance on a difference, and a port that needs another actor's consent (TASK-247a,
  q1403–q1407).** When a governing body changes **what** an allowance multiplies (WHS 2024: match play takes
  90 % of the **difference** between Course Handicaps, not of each), compute the difference on the same
  exact unrounded integers the stroke-play path uses (`courseHandicapScaled`) and round **once** — and pin a
  fixture where rounding first gives another answer (10.4 v 15.0 → 4, not 5). A seed that waited a release
  (q1377) goes in the next migration with `ON CONFLICT DO NOTHING` and a `down` that removes only unused
  platform rows (`1789015000000-TournamentR4Rulesets`), and its integration test asserts the presets name
  nothing newer than the release before parses. A hold on another module's resource that **its owner must
  accept** (a venue's tee sheet) is never written straight through a port: it is a booking subject the
  owner's acceptance path already decides, so until that subject exists the allocation stays pure and the
  integration is a task (TASK-247b).
- **A sport's own card behind a bracket match, a second subject on another module's row, and an optional field
  an admin form must leave out (TASK-247b, q1408–q1413).** When a sport needs more than the `{a, b}` wire can
  carry about a match (golf's hole-by-hole card), keep the match an **ordinary bracket match** and give the
  detail **its own row keyed by the match** (`tournament_golf_match_cards`), written under the match's own write
  lock through a match-service seam that takes a callback (`writeMatchCard`, the `reportOffline` shape): the
  callback stores the card and answers the result it decided, which is reported **in the same transaction
  through the normal path** — so confirmation, advancement, rulings and corrections need no second path, and the
  bracket stores a summary row the strict wire already parses (holes won). A field that changes what a ruleset
  offers is **optional and omitted with its old meaning** (`matchPlay`, `teamFormat`), and every reader of the
  sport's JSON schema must know it: the admin form derives controls from `z.toJSONSchema`, so an optional
  property is read from `required` and left **out** of the settings when empty (`settingsFromForm`), never sent
  as `null` or fixed to its only literal. When another module's row gains **a second subject** (a venue booking
  for a tournament), make it a nullable id beside the first with a `num_nonnulls(…) = 1` CHECK, keep what only
  the new subject needs in a **side table** the owner keys by the row, **exclude the new subject from every
  read whose strict wire names the old one** (and refuse it at the old wire's mapper), and give the new subject
  its own route and wire. A migration that touches two modules' tables is **split per owner**
  (`1789015100000`/`1789015110000`), because suites that hand-list one module's migrations cannot apply the
  other's. A write on another connection inside a transaction (the tee block) must be undone in the `catch`.
- **A number the venue owns, a subject of its own in another module's inbox, and a competition a side plays
  (TASK-247c, q1414–q1419).** When a tournament names another module's resource **by the venue's own number**
  (a start list's "lane 7"), bind it to the owner's rows by an order the owner already keeps and shows — lane `n`
  is the `n`-th active single-cell unit in layout order (`venueLanesByNumber`) — rather than a mapping table
  nobody maintains, and hold it through the owner's **existing write** (`holdUnits` under the venue lock, so the
  exclusion constraint is the referee). A request another module routes into a business inbox gets **its own
  subject type** (`tournament_hold`) whenever the existing subject's panel reads a wire the new row breaks, and
  the module keeps who asked on its own side table (`requested_by`, nulled by erasure) to tell them the answer —
  never by reading the conversation. A notice whose catalogue entry carries variables is **not a placeholder**
  (a placeholder has none): it ships with copy, deep links as paths with ids (`/b/{{businessId}}/inbox/…`), in a
  copy migration of its own so the suites that hand-list one module's migrations build no notification tables.
  A competition a pair plays as one entry (four-ball stroke play) is a card of **every partner's holes, partner
  by partner**, an engine that answers the side's per-hole net (`fourBallStrokeRound`) and feeds the countback
  those nets with no handicap left, and an optional wire marker (`fourBall`) the clients draw two rows from.
- **A match of more people than a match row holds, a jsonb field the reader must name, and a place for every
  format (TASK-248a, q1420–q1425).** When a format plays more people per match than the row's two entries
  (rotating partners: games of four), keep the match an **ordinary row** whose entries are each side's first
  player and put the rest on a **side table keyed by match and side** (`tournament_match_partners`) — never
  invent pair entries, which would count against capacity and appear in every entry list. Then teach the one
  question every path asks (`sideOf(match, members, userId, partners)`) about the extra people and load them
  wherever members are loaded (`playingEntryIds`), so report, confirm, rulings and offline replay need no
  second path; the detail view gains an **optional** field (`partners`). A paired-later format's history is
  **rebuilt from the stored rows** by a pure function (`rotatingHistoryOf`) and the promise is property-tested
  over **random stored histories**, not only the engine's own. A lenient reader of a jsonb column
  (`formatSettingsOf`) must name **every** optional field it should keep — `swiss` was written and silently
  dropped on read for a release, and only the integration suite (a real row) can see it; assert the read-back
  there. A circuit places a format by a **pure placer over the rows it already reads** (`doubleEliminationPlaces`,
  `aggregatePlaces`), `null` until the format is finished, so an unfinished stop says `scored: false` for free.
- **Another module's booking taken as the schedule's bounds, and the extra players counted everywhere (TASK-248b,
  q1426, q1427).** When a tournament act must use what another module **already booked** (a league week's courts
  and slot), the owner's read-only port answers exactly that, and **only while the booking stands** (`weekOf`:
  `accepted`, league not cancelled, units' labels in layout order) — the tournament side stores a **number** that
  names it (`league_week`), never the courts or a copy of the slot, so a cancelled booking refuses the next act
  (`league_week_unavailable`) instead of scheduling on courts nobody holds. The check is a pure contracts function
  (`leagueWeekProblems`, courts by `courtKey`, half-open window) asked inside `schedule` beside `scheduleProblems`,
  with the port and the circuit store injected `@Optional()` (old constructions keep compiling). A number that
  indexes another row's list is **cleared when that row changes** (a circuit's league). And once a side table adds
  players to a match (`tournament_match_partners`), every reader keyed on the match's entries must load it too —
  the notifier (a side is its entry plus its partner) and the schedule's slot (`players` and `entries`) — or a
  partner is silently missed; the unit test that proves it schedules a match of **only** partners against their game.
- **A governing body's file, and a rating recorded once and rated by period (TASK-248d, q1450–q1454).** A file
  another body imports is a **pure builder in contracts over plain rows** (`duprMatchesCsv`, `usattResultsCsv`):
  its header is the body's template column for column, read from the body's own file where one can be fetched and
  otherwise cited with what is unconfirmed (a PRD question, never a format presented as official); it keeps only
  what the rules allow (final, played; never a bye, a forfeit, a walkover or a retirement), each match once in
  match-id order, and answers what it left out and why; cells go through `toCsv`, and a cell that must start with a
  digit is written so (`11-5`, never `-5`). A number derived from results across tournaments (the JEIGER rating)
  is **recorded once per match** — the post-commit domain event (`tournament.match.final`) enqueues a job whose
  idempotency key is the match id, and the record row's key is the match id too, so a redelivery records nothing —
  then **rated by fixed period** under one advisory lock from the rows as they stand then, with the sweep as the
  backstop for a lost event. The algorithm is a pure function held to its paper's worked example **to the printed
  digits** (a paper that rounds intermediates is matched within one unit of its last digit, never `toBeCloseTo` on
  a number it never printed unrounded) and every constant it takes is a config row.
