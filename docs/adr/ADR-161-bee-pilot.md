# ADR-161 — Dates powered by Bee: the pilot gate, the questionnaire, proposals and the cohort manager

- **Status:** Accepted
- **Date:** 2026-10-03
- **Task:** TASK-105b (Bee's API; the clients are TASK-105c, the consoles TASK-105d)
- **Refs:** PRD `DATE-7` ("Bee AI assistant pilot") · feature map §15 ("Dates powered by Bee (AI
  assistant, questionnaire, no-swipe matching, invite-only pilot)" — Super Admin: "AI assistant console,
  questionnaire CMS, cohort manager, geo flag"), §33, §37 row 3 · ADR-015 (flags), ADR-073 (candidates),
  ADR-075 (matches), ADR-108 (a match no like made), ADR-160 (experiments) · PRD §12 q448, q1076
  (updated), q1082–q1088 (new)

## Context

Feature map §15 gives Bee one row and four words of admin column. Everything around it was already
built: the deck's candidate engine (P65), matches and their chat (P67), a match with a non-like origin
(P87c), the AI engine with its gates (P27), the flags' invite cohort (ADR-015) and, since TASK-105a, the
`bee_pilot` experiment surface with a `swipe` and a `bee` arm (ADR-160). No document names a question,
a number, a prompt or what a proposal is.

## Decision

### 1. The questionnaire is choices, curated, one per deployment

`bee_questions` holds `single`, `multi` and `scale` (1–5) questions with labels per language, curated at
`/admin/dating/bee/questions`: `draft → live → retired`. A draft may change anything and may be
deleted; a **live** question keeps its kind and every option somebody may have picked (an answer is a
list of option keys); a retired one is read-only and its answers stop counting. **There is no free
text** (q1082), so what Bee sends a model about a person is the labels of the options they picked —
text an administrator wrote. `bee_answers` is one row per person per question.

The CMS asks `permission.catalog.read|edit`: the copy is user-facing product writing, the content
desk's job, and that permission already covers "write or retire an item in any content catalogue". No
new permission.

### 2. Who is in the pilot: the experiment arm, asked two ways

`BeePilotGate` is the only place Bee asks. A person is in the pilot when the `bee_pilot` surface gives
them the `bee` arm. That answer **contains** the cohort gate — the surface's flag is `bee_pilot`, whose
`beta` cohort is the invite list and whose `countries` are the geo rule — so Bee adds no invite check of
its own (ADR-160 §2: an experiment never widens its flag, and a second opinion could disagree).

- The person acting is asked with `expose()` in the request's context (the edge's country): Bee is
  being shown to them, so the exposure is counted.
- Anybody else — a candidate, the other side of a proposal — is asked with `assignmentFor()` (no
  exposure) in `{ userId, country: <profile country> }`; no country is out (q1085).
- No running experiment is "not in the pilot": `null` is the status quo (q1083). The whole cohort on Bee
  is an experiment weighted 0 / 10 000.
- Every failure answers "not in the pilot".

Outside the pilot `GET /me/dating/bee` is `{ offered: false }` and nothing else, and every other route
is 403 `flag` — except **declining**, which is never gated.

### 3. A proposal: drawn once a day, by answers, chosen by a model when one can

The first `GET /me/dating/bee/proposals` of a UTC day claims the day (`bee_proposal_runs`) and draws:

1. the deck's own pool, `CandidateEngine.recommend` — Date Mode, distance, filters, exclusions, blocks,
   Snooze, Incognito;
2. minus everybody ever proposed with the viewer (`bee_proposals` is unique per pair, q1086) and anybody
   already in `bee.daily_proposals` proposals that day (the load on one person);
3. **only people in the pilot** with a complete questionnaire;
4. ranked by `beeCompatibility` (contracts: same option, Jaccard, scale distance; `null` when two people
   share no answered question) and cut to `bee.shortlist_size`;
5. the `bee.proposal_prompt_key` prompt picks up to `bee.daily_proposals` **by tag** (`C1`…`Cn`, never
   an id) with one sentence to both people. `beeResolvePicks` drops an unknown tag or a repeat. When the
   model cannot answer (unregistered, AI off, refused, too slow, not the agreed JSON, nothing it named
   exists) the shortlist's head is proposed with `rankedBy: 'answers'` and no reason.

The prompt ships **unregistered** (q1084), so on a fresh deployment nothing leaves the building. A draw
that throws gives the day back.

Every read re-asks the other person: still in the pilot, unblocked, in Date Mode, not hidden from the
reader. A proposal that fails is **filtered, never deleted**, so it returns when they do. An accept also
re-asks `SwipeService.assertSwipeable`. The answer table is `beeRespondDecision`: the same answer twice
is `unchanged`, the other one after an answer is `already_answered`, and an expired or closed proposal
refuses. The second accept calls `MatchService.createFromBee`, Instant Match's path with `origin:
'bee'` (P87c shares one private `createFromOrigin`). Its `claim` re-reads the proposal under `FOR
UPDATE` and marks it `matched` **inside the match's transaction**, so a proposal that moved between read
and lock takes the match back. Nobody is told when Bee proposes them, and neither side sees the other's
answer until the match (q1088).

Mutating routes carry no `@Requires()`. §29 sells no tier of Bee (q543), so `answer` and `respond` are
waived `universal`.

### 4. The cohort manager writes the flag, under its lock

The invite list and the countries **are** `bee_pilot`'s `targeting.cohort` and `targeting.countries`.
`/admin/dating/bee/cohort` stores nothing of its own. Each write calls `FlagsService.update(key, mutate,
actor)`, new here: a read-modify-write inside the transaction that holds the flag's row lock, validated
and audited like any flag write. `set` now delegates to it.

`set` alone would lose one of two invites sent at once. The integration test sends two, and with the
lock removed it fails. Writes ask `permission.flag.edit`, the same as `/admin/flags`. The flag's
**state** is not changed here, so a cohort can be prepared while the pilot is off. Nobody is notified of
an invite (q1087). The list holds at most 500, the flags' bound.

### 5. Data rights, and a gap closed for every flag

The `bee` contributor erases a person's answers, every proposal naming them from either side, and their
draw days. Its export lists their answers and their proposals with **their own** answer only.

Until now no `targeting.cohort` was ever scrubbed, so an invite outlived the person invited. A new
`flag_cohorts` contributor in `FlagsModule` takes an erased id out of **every** flag's cohort, as an
audited write by nobody, and its export lists the flags that name the person.

`GET /admin/dating/bee` is the read-only assistant console. It shows the flag's state, the size of the
invite list and its countries, the surface and arm, whether AI is on and a chat model available, the
prompt key, the four rules, and counts of questions, people who answered, and proposals by status and
ranker. It never names a person.

## Consequences

- `matches.origin` gains `bee` (`matches_origin_check` re-created; the catalogue snapshot updated).
  `1789010600000-BeePilot`'s `down` refuses while a `bee` match exists.
- The deck and Bee share one candidate pool and one pair check, so a filter, a block or Snooze means the
  same thing in both.
- The other person's filters are not asked, the deck's own asymmetry (q1088).
- Clients render `GET /me/dating/bee` and the proposals: the web at TASK-105c (an invitation above the
  People deck and `/dating/bee`; the deck stays, PRD §12 q1089), the phone at TASK-105e (the same
  invitation and `/dating/bee` natively; the questions drawn in English, q1094). The console
  (TASK-105d) draws the three admin surfaces at Dating ▸ Bee/Experiments. A **readiness sentence**
  names the first missing piece in fix order: the flag, then an empty invite list (while `beta`), then
  the `bee_pilot` experiment (none running, paused, or giving `bee` no share or traffic), then a
  questionnaire with nothing live. Next comes the read-only assistant console, then the **cohort
  manager** (invite by id, take off, countries, where empty is said to mean no restriction). The
  **questionnaire CMS** has its own page under `permission.catalog.*`: one line per option (`key |
English | Spanish`), and a live question's kind is drawn fixed. Languages with no box ride through
  an edit untouched (PRD §12 q1092).
- A second AI-backed dating feature would follow the same shape: tags, never ids; answers, never words a
  member typed; a fallback that is the platform's own ranking.

## References

- `packages/contracts/src/bee.ts`
- `apps/api/src/modules/dating/bee/`; `src/modules/dating/matches/match.service.ts` (`createFromBee`)
- `src/modules/flags/flags.service.ts` (`update`, `removeFromCohorts`) and
  `flag-cohorts-data-rights.contributor.ts`
- `src/migrations/1789010600000-BeePilot.ts`
- `test/integration/bee.integration.test.ts`, `test/modules/dating/bee.test.ts`,
  `test/modules/dating/instant-match.service.test.ts` (createFromBee),
  `packages/contracts/test/bee.test.ts`
