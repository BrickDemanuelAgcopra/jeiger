---
paths:
  - 'apps/api/src/modules/dating/**'
  - 'apps/api/src/modules/social/**'
  - 'apps/api/src/modules/trust/**'
  - 'apps/api/src/modules/profile/**'
---

# Dating, matches, chat, verification, visibility, detectors

Patterns learned while building these areas, moved verbatim from the root CLAUDE.md.
Loaded only when Claude works with files matching the paths above.

- **A read model over another module's facts, an index that is maintained but never searched, and a
  tier that is data (`modules/dating`, TASK-065).** When a document's rows belong to another module, the
  **owner of the decision** ("what is a candidate") registers the source and the **owner of the rows**
  answers a narrow facts port (`DATING_PROFILES`) that applies the visibility rule in SQL and **throws** on
  a failed read — a document built from a hollow read matches nothing, or everything, and a thrown load is
  redelivered. Two meanings that shared one config row are separated: `search.index_rules.people` says
  whether the indexer _maintains_ the candidate index, and `PUBLIC_SEARCH_TYPES` keeps `/search` off it
  **in code**, because a privacy boundary must not be one administrator click away. A shared strict
  mapping is not a reason to add fields: every catalogue answer rides `attributes.<bucket>.<field key>`,
  and the engine's own leaves are named once in contracts (`PEOPLE_FIELDS`) so the builder and the query
  cannot spell them differently; a value that drifts (an age) is stored as what does not (a birthdate as
  days) and translated at query time by a pure function swept against the reference. **A filter tier is a
  catalogue flag** (`profile_fields.premium`), not a list in code, so the nine fields a document prices are
  a seed and a migration on untouched rows; a filter with its own region gets **its own feature key**
  (`filters.ethnicity`) so `eligibility_rules` confines it and the matrix prices it, and it ships closed.
  A premium filter is **refused on the write route** (`@Requires`) and **dropped on the read route** — a
  page is not the place for a 403. Ranking is a pure contracts function of a **recomputable seed**
  (`utcDay:viewerId`): nothing to mint, a lost cache costs one identical recomputation, a cursor carries
  its seed. Exclusions are applied **to the query and again to the cached page**, so a block never needs a
  `SCAN`; a failing exclusion source fails the page, a failing visibility contributor hides. When one
  process (the indexer) lacks a module another half needs (`SocialModule`), split the module along the
  deployables (`DatingIndexModule` / `DatingModule`) rather than inject `@Optional()` what the engine
  requires. And when a `DROP SCHEMA` suite needs PostGIS, it recreates the extension itself.
- **Swipes, a quota that already exists, and a rule two surfaces apply (`modules/dating`, TASK-066).** A
  **relation the feed excludes on and a pair check decides** is one PostgreSQL row per pair with the rule in
  its CHECKs (`dating_swipes`: two actions, an undone row is a pass); the **time series beneath it** is
  Cassandra, written **after commit** through an `afterCommit` queue, best-effort, append-only by the absence
  of a code path (a grep test allows DELETE in the data-rights contributor alone), keyed a second time by the
  other person so `AUTH-6` can find the rows — and the log, not the state, is where an undo is a row. **Do not
  write a second counter**: a daily like quota is `QuotaService.consume` under one exported counter name
  (`LIKE_QUOTA_COUNTER_KEY`), period `daily`, the boundary in `quota.reset_timezone`; a **plan-scoped config
  row** is resolved as the highest value across `EntitlementResolver.planIdsOf(context)`, and a key with no
  default **refuses** (503 `unconfigured`) rather than invents, with the staging seed reporting it `deferred`
  rather than writing a number. Consume **before** the transaction, release whenever the write did not
  happen, and mirror the guard's refusal shape (403 `{reason:'quota', resetsAt}`). A **decision a client also
  draws** (`swipeDecision`, `backtrackDecision`) is a pure contracts table; the service takes the **actor
  advisory lock** for every write and the **pair lock** before reading the reverse row, so a race cannot lose
  a mutual like or undo a row that stopped being the latest. A mutation another module reacts to is **one
  event with the payload saying which** (`dating.swiped`) plus a **read port** the subscriber re-verifies
  through (`DATING_LIKES`); an admin console over rules it does not own **explains and names the editor**.
- **A conversation kind another module governs, a rule shipped as "nobody", and a refusal after a
  settlement (`modules/dating` matches, `modules/social`, TASK-067).** A conversation whose _rules_ belong
  to another module gets **a port to open it and a registry to gate it**: `MATCH_CHATS` (the `EVENT_CHATS`
  split — the owner decides that there is a match and who is in it, social stores the thread) plus
  `ConversationRulesRegistry`, asked on **every send and every typing event** for `GATED_CONVERSATION_KINDS`,
  which **refuses a gated kind nobody registered** and a contributor that throws — a locked kind with no
  lock is the bypass the "catalogued, not creatable" note exists to prevent, and a chat that showed
  "typing…" would leak the lock. A **rule written against catalogue keys nobody has chosen ships as no
  rule** (`match.first_move_rules: { rules: [] }` — either may move first; the gender option lists ship
  empty), evaluated **both ways** so a rule that names both sides names nobody, and the answer is **stored
  on the row at creation** so a later profile edit does not move a match's goalposts. A rule input a module
  must read **whatever its visibility** (gender, orientation, an Opening-Move count) leaves the owner
  through a **named method that answers no more than the decision needs** (`matchFactsOf`). Creation across
  a crash is made idempotent by **one conditional attach whose success runs the effects**
  (`attachConversation … WHERE conversation_id IS NULL RETURNING`): the redelivered event finishes it and
  never doubles a notification. A decision made **after settling a lapsed deadline under the lock returns
  the refusal and raises it outside the transaction** — a throw would roll the settlement back with it
  (P58 again). A migration that touches **another module's table** (template copy) is **its own file**
  beside the table's, so a module-only integration suite applies the table alone. A **timer another module
  pauses** (`user.mode_changed`) resumes by exactly the pause and **only when both parties are back**.
- **A link that shows another module's live truth, and a draft seeded from a relation (`modules/dating`
  share-date, `modules/event` drafts, TASK-069).** A shareable page that must stay "updatable" **stores the key,
  not the content**: `date_shares` holds a token hash and an owner, and every read asks the owner's narrow port
  (`EVENT_DATE_FACTS`), so a venue change is what the next viewer sees and the expiry (`shareDateExpiresAt`) is
  recomputed from the live slot — there is no copy to go stale and no sync job to lag. The token is ADR-054's
  recipe (256 bits, SHA-256 stored, `t` in `SENSITIVE_KEYS`), **shown once**: a change notice to the same people
  carries no link, and "one live link per owner and subject" is a partial unique index with minting revoking the
  last under an advisory lock. A **safety feature §29 sells no tier of** has no feature key: gate it with a flag
  whose targeting is the geo rule plus a domain rule, waive the route `universal`, and never gate the revoke. When
  a module needs **one more answer from a registry it already asks** (who is the other seat of this match), add an
  **optional hook** that fails closed (none, a throw or a disagreement = no), store the answer on the draft, and
  **re-ask the rule at the act that uses it** (conversion, then send). A column that becomes nullable gets a
  CHECK naming the legal sources, and a unique index over it becomes `NULLS NOT DISTINCT`; every integration
  suite that hand-lists migrations and maps the entity needs the new one (nine did). The `apps/web` jest-dom
  matchers are extended onto web's own `expect` (`test/setup.ts`, types in `test/jest-dom-vitest.d.ts`) while
  `@jeiger/ui`'s jsdom hold splits vitest into two peer instances. **A new `@OnDomainEvent` class is one more
  consumer parked on the shared `streams` connection**; shutdown therefore halts every loop and disconnects that
  connection before awaiting them, or `app.close()` grows by a `BLOCK` window per consumer.
- **A decision a person or a vendor makes about a person, and a rule that is a region's precondition
  (`modules/trust/verification`, `modules/profile`, TASK-070).** A **badge another module decides** goes through a port
  on the owner of `user_badges` (`VERIFICATION_BADGES`) whose rule is stated: an engine that re-runs never overrides a
  person (`EARNED_BADGES`), a **new decision about a new attempt** is the newer decision (verification). **Nothing is
  decided by a machine until an administrator says so** — a threshold that is a false-accept rate ships `null` and
  every item reaches the queue with the score beside it; a vendor with no document behind it is a **port with a
  `none` adapter**, and an outage is "a person decides", never a refusal. **One open attempt per subject** is a
  partial unique index, and a **provider session id is unique**, which is what makes a redelivered webhook stale
  under the row lock; call the provider **before** inserting the attempt so a refused provider costs no retry.
  Verify a signed webhook against the **raw body** (`rawBody: true`) in constant time, accept the vendor's
  documented prefix, parse its payload **non-strict** (a vendor adds fields) and store only what a rule needs — a
  birth date is read to answer "under age on the day" and dropped. **A region's precondition of a mode** is a flag
  whose `countries` targeting is the region, asked in **both** places: the toggle (a `blockedReason`) and a
  **mode hook** over the same gated keys, so somebody already inside when the region opted in is gated too — the
  mode step now receives the request's country for it, and a request with no country resolves the flag off
  (recorded, q411). **Where somebody appears is not where their rules come from**: a virtual location (Travel Mode)
  moves the candidate origin and the document, never the country. A **detector over a device's reports keeps the
  minimum** (one point, a TTL from config, only where the lawful basis allows), records its finding under a
  per-day UNIQUE before filing, and answers the caller the same receipt whatever it found. Biometric evidence is
  **ordinary media with a private owner type** the public-types schema refuses, shown to a reviewer through a narrow
  signed-URL port. A lockfile change can move which of two vitest peer instances jest-dom links to — the
  `expect.extend` + restated-types fix is per package (`apps/web` P69, `@jeiger/ui` P70).
- **A safety model before persist, a structured message, and a mode read per viewer (`modules/social`,
  `modules/dating/visibility`, TASK-071).** A **machine judgement about a person's words** is one service behind a
  port (`MESSAGE_REVIEW`) that every surface carrying those words asks — the chat send path and the Note hook — so
  two surfaces cannot judge by two rules. It runs **after the shape and the dedupe and before any allowance or
  write**, so a refusal costs nothing and leaves no row. Its thresholds are false-positive rates and **ship
  `null`**, and with none set the model is **never asked** (a fresh deployment sends no private text to a vendor);
  a model that cannot answer (no prompt, refusal, timeout, prose) is a **config decision** (`onUnavailable`), and
  a synchronous caller bounds the wait itself (`ai.timeout_ms` is a generation bound). Log the outcome and score,
  **never the text**. A **message with structure** is a kind plus a `payload` the server builds from **ids and keys
  only** (a GIF re-resolved by provider id at the configured rating, a voice note that must be an `audio` item on
  that conversation, a catalogue question frozen in the sender's locale) — one JSON column parsed on every read,
  unreadable reads as `null`, cleared by the tombstone. A **line the platform writes on somebody's behalf** is not a
  move: no gate, no allowance, and the domain event names the message kind so a timer's listener can skip it. A
  **Cassandra column added to a live table** is `ALTER TABLE … ADD IF NOT EXISTS` in its own migration (5.0's no-op
  form keeps the "every statement idempotent" rule). A **visibility rule that depends on the viewer** (Incognito:
  seen by the people you liked) cannot be an index field — decide it **at read time on every page, cached or
  fresh**, beside the index hide for the rule that does not depend on the viewer (Snooze), and fail the page when
  it cannot be read. **Two reasons to pause one window** are one resume condition over both people's state (in
  Date Mode _and_ unsnoozed), so whichever reason lifts last resumes; which reason holds it is derived, not stored.
  A **plan-granted mode that must end with the plan** re-asks `can()` on `subscription.changed` **and again after
  the entitlement cache TTL**, because the listener that invalidates that cache runs in no guaranteed order. A
  consumer a publisher's payload never fed is a bug the unit test's hand-built envelope hides — assert the
  **published** payload (`message.sent` never carried `senderId`; P67's backstop was dead).
- **A machine that judges a person, and a threshold that can be measured (`modules/trust/detections`,
  TASK-085b).** A detector's two acts are **annotate a queue** and **open a case**, and enforcement is
  neither: state that as a type the outcome has nowhere to put an action in, plus a **grep sweep** over
  the folder for `EnforcementService`, `RESTRICTIONS` and the `trust.action` event (P58's "by the absence
  of a code path"), because an absence is what a later prompt removes by accident. Both deciding keys
  ship with **no default**, and the "is anything configured?" question is asked **before the model is
  reached** and **narrowed by the subject**, so the shipped state is "no text left the building" rather
  than "the answer was discarded". Count the switches that ship **closed** and say so — `ai.enabled`
  defaults to `true` (ADR-034's kill-switch argument), so "four off-switches, all off" is one door too
  many and P85a's header already said it. **The set of detectors a scorer may consider is an argument,
  never a default**: one detector's subjects overlapping another's is enough for a prompt's answer to
  file under the wrong model _and_ consume the per-day row the real detector needed — a comment saying
  "that cannot reach here" is not the guard, the argument is. **An excerpt is cut from the original**:
  slicing the string you normalised to search returns the needle by definition, so the quotation a
  moderator reads becomes the model's re-typing rather than what the author wrote — keep an index map.
  And when a candidate list is one source while the header names three, the missing ones are usually
  where the feature earns its keep (a detector opens a case with no report, so "reported accounts" is
  the one population a detector-driven scan must not be limited to). A new detector composes into the seam the deterministic rules already
  fill (`{provide: POLICY_SCAN, useExisting: PolicyDetectorPass}`) — the rules run first and their
  findings stand, and no caller changes. A **detector may not speak about a subject its catalogue row
  does not list**, applied twice (the prompt is only told the ones that apply, and the outcome drops the
  rest); a scan whose subject **does not exist yet** annotates and can never file, because there is
  nothing for a case to be about. A model's **quotation is located in the text and dropped when it is not
  there**, keeping the finding — an invented quote reads exactly like a real one to the moderator
  deciding the case. The finding is **recorded before the case and once per UTC day**, carries the
  threshold that was in force rather than only the score, carries **no text**, and a failed filing leaves
  a row that says so. A rule that is **arithmetic rather than a prompt** is a pure contracts function
  normalised into the same 0…1 threshold map, with working weights and **no deciding number**, versioned
  in a table with `ai_prompts`' two indexes and shipped **empty** so the catalogued weights score and the
  row records `model_version NULL`. Facts about an account come from a port that answers **numbers, never
  rows** and never an IP in any form, and **a fact that cannot be read raises nothing**. Score only the
  people the module has already heard about — "is this complaint part of a pattern?" is a question a
  machine may ask; "who looks suspicious?" is not. And because a threshold nobody can measure is a guess,
  every case decision **derives** a verdict on the detections that opened it — after the commit, never
  able to fail it — a person's explicit mark overrules a derived one and never the reverse (a `WHERE` on
  the upsert, not a read-then-write), and a rate nobody has judged is **`null`, never zero**.
- **A board over another module's vocabulary, and a count a lock protects (`modules/social/forum`,
  TASK-088b).** When a feature names "categories" and "cities" and no document lists any, it is filed
  under the **platform's** taxonomy and geo, checked through `CategoryService`/`LocationService` at the
  write and never joined: a second list beside the taxonomy drifts from the one everything else uses, and
  the admin's "taxonomy" becomes a **read** of which ones are in use (with `null` names where a row stopped
  resolving) rather than an editor. A category filter walks the tree in a pure contracts function
  (`forumCategoryScope`, swept against "walk the parents") and falls back to the category alone when the
  tree cannot be read. A flag that **stops new posts only** is asked at the acts that begin something, for
  the **subject's** country (the thread's city, not the writer's), and refuses with 403 `flag` rather than a
  503 whose message the error filter strips. A count **recomputed by subquery** is only right under the
  parent's row lock: with it removed, ten concurrent replies left `reply_count = 2` — each transaction
  counted before the others' rows were visible — so the concurrency test is the lock's only witness and is
  mutation-checked. A surface with **no second reader** (§19's Business column "—") files with trust alone,
  under the `CASE_ENTITY_TYPES` name the feature map already gave it (`talk_post`), and a removal listener
  tries the id against each table it owns.
- **A live session between two people, a media server the deployment runs, and a privacy rule that
  needs both sides (`modules/social/calls`, TASK-104a, ADR-155 → ADR-156).** A real-time feature whose
  **state** must survive a pod and a timer is a Postgres row driven by a pure contracts machine
  (`callTransition`); the media is a self-hosted Jitsi's, and JEIGER's part of it is **one room token per
  party** (HS256 for Prosody's `app_id`/`app_secret`, `room` = this call's room only, `exp` at the
  call's cap) issued only by the acts that admit somebody (start, accept) — so a second device is
  refused by the machine, not by a lock. When the token names a row that does not exist yet, **mint the
  id first** so the provider is asked before anything is written. **One live X per person when a person
  is either of two columns** cannot be a unique index: take both people's advisory locks **sorted**
  across the check and the insert, and prove it with a store that **pauses between check and insert**
  (five simultaneous callers → one ring; with the lock removed, five). A timer is a delayed job **and**
  a settle-on-touch through the same machine act (`lapsedAct`), the settlement committed even when the
  act that found it is refused. **A move made in a process with no socket server** (the worker's timer)
  reaches sockets the same way as one made by a request: every move publishes one domain event, and a
  listener registered **only where the gateway runs** re-reads the row and emits — so a redelivered
  event says what is true now, and a stale ring is never announced. A **privacy rule a client could
  ignore** (Jitsi P2P off) is said in the session _and_ recorded as a deployment requirement in the
  ADR's runbook — a URL fragment is advice; verify a token with `jose.jwtVerify` the way the server
  that consumes it would. Replacing a provider catalogue widens and narrows `${list()}` CHECKs: an
  unreleased migration may be edited in place (revert locally first, while `dist` still holds the old
  one), a released one never. A CHECK "ended ⇔ reason **and** time" over a conjunction let a live row
  carry a reason: write **one equivalence per column**; only the real database showed it.
- **A pilot that is an experiment arm, a model that picks from tags, and a flag list two admins edit
  (`modules/dating/bee`, TASK-105b, ADR-161).** When a feature is "invite-only" and also an experiment arm,
  **ask the arm and nothing else** (`BeePilotGate`): the surface flag already holds the invite list and the
  countries, and a second invite check is a second opinion that can disagree. Ask it **two ways** — `expose()`
  for the person the feature is being shown to (the request's context), `assignmentFor()` for everybody
  else, placed by **their profile's country** (no country is out) — and gate **both sides** of anything
  two people share, at the write _and_ on every read, filtering rather than deleting. A mutation check found
  a guard that was not the only one (answers were loaded only for admitted people, so removing the filter
  changed nothing) and a test that only looked at the page: **assert the stored rows**, and mutate the
  source of the decision, not one of its consumers. A model that chooses people is shown **catalogue text
  under tags** (`C1`…), never an id or a member's words; resolve its tags against what was sent, and make
  every failure the platform's own ranking. A **partial edit of a flag's targeting** (one invite) is a
  read-modify-write under the flag's row lock — `FlagsService.update` — never `rowFor` + `set`, which lost
  one of two concurrent invites when the lock was removed. A cohort is personal data: erasure takes the id
  out of every flag's `targeting.cohort` (`flag_cohorts`).
- **Automatic lines in somebody's thread, and a schedule that a reply cancels (`social/inbox/automation`,
  TASK-332).** React to `message.sent` only when `senderId` is a string: a system line has none, which is
  what stops an automatic line answering itself. Record which side wrote in one upsert that **answers the
  row as it was before** (a CTE reading before the write), so "first message" is a fact of the database and
  a redelivered event sees a later state. Each line is **claimed before it is written** (a conditional
  stamp, or the scheduled row leaving `pending`), so the failure mode is a missing line, never a duplicate.
  A scheduled line is a row with a `due_at` column read by one sweep on a queue the worker already drains
  (its own job name on `messaging-retention`, no new queue to claim in `values.yaml`), and it is **judged
  again at send time** by a pure contracts function with named verdicts. New literal paths never go under a
  controller that owns `/:id` at that level. The limits are a config key with no default. A fact another
  module owns that must stop the schedule (the customer booked) is **heard from that module's domain event**
  and kept as an instant on the thread's own row, read again at send time; an event that names no customer
  (`venue.booking.updated`) is read by its actor, minus the business's own team. A line's notice to the
  customer is keyed by **the claim that wrote the line**, not by the message it produced.
