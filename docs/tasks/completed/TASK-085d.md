- [x] TASK-085d · 2026-09-22 · PRD REV-3 (touching RST-1, NOT-1, AI-1, AUTH-6, CFG-1, FLAG-1) · PDD §4 `restaurant`, §5.2, §21 · Feature map §16 row 8, §22, §32, §38 · ADR-102 · **PRD §12 q624–q628 (new)** · **Acceptance — “survey delivery test” — proven four ways: contracts property tests, api unit tests over every state the send can be in, integration against real PostgreSQL, and the whole flow run by hand against a live `api-core`.** · Files: contracts `guest-surveys.ts` (new: the template and the question library, the three question kinds, `validateSurveyAnswer`’s structured field errors, `summariseSurveys`/`npsBucketOf`, `parseSurveySentiment`, `acceptSurveySummary`, `surveyFiguresToWire` and every wire shape), `restaurant-surfaces.ts` (`surveyAnswerPath`), `config-keys.ts` (nine `survey.*` rows), `flag-keys.ts` (`guest_survey`, gating nothing), `notification-templates.ts` (`business.guest_survey`, SMS + email), `errors.ts` (`'gone'`), `waitlist.ts` (`RestaurantRulesView.survey`), `index.ts`, tests; api migrations `1789007000000-CreateGuestSurveys`, `1789007010000-SurveyNotificationCopy`; `modules/restaurant/surveys/**` (store, service, analyser, controllers), `guest-contact.ts` (extracted), `restaurant.announcer.ts` (`surveyInvite`, the one notice that raises), `restaurant.jobs.ts`/`-timers.service.ts`/`-jobs.module.ts` (two job names, their keys, the worker branches, the sweep), `restaurant.store.ts` (`reservationsByIds`), `restaurant-capabilities.service.ts` (`surveyFlagOn`), `reservations/reservation.service.ts` (schedules on `complete`; `contactOf` delegates), `restaurant.dto.ts`, `restaurant.errors.ts`, `admin-restaurant.controller.ts`, `entities/restaurant.entities.ts`, `restaurant.module.ts`, `restaurant-data-rights.contributor.ts`, README; notification seed `survey-copy.ts` + registry; `common/filters/all-exceptions.filter.ts` (the 410 fix); tests (`test/modules/restaurant/guest-surveys.test.ts` 36 new, the suite harness’s survey half, `restaurant-controllers`, `venue-booking-seams`, `seed-and-dto`, `error-mapping`, `requires-sweep` (a tenth `signed-callback` entry), `check-catalogues.snapshot.json`, the OpenAPI surface (+4 paths), `test/integration/restaurant.integration.test.ts` (5 new)); docs (ADR-102 + index, PDD §5.2/§21, PRD §12 q624–q628, feature map §16/§22, the module README, the CLAUDE.md pattern, Pending notes on 085e).

  **Prompt:** P85d · **Commit:** `c11a048` + this record’s own.

  **What the documents decided, and what was therefore not built.** Feature map §16 row 8’s Business column is “View dashboard” and nothing else, so the survey’s questions are the `survey.template` **config row** (region-scoped, edited in Central Settings) and there is **no per-business editor** — the obvious guess would have been a table, a settings service, a screen and a gate that no document asks for. §29’s entitlement matrix names no survey tier, so there is **no feature key**: one would refuse every account at `can()`’s `plan` step rather than gate anything (q543’s fourth sighting), and the capability is the `guest_survey` flag, whose `gates` list is empty and which is therefore asked in the service (P82b) — at the send and the venue’s read, and **never** on a route a guest already holds a link for. “Custom questions” ships **empty**, because no document names one.

  **Verification**

  ```text
  turbo run typecheck                  23/23
  turbo run lint                       23/23 (oxlint 1.83.0 held — 1.85 adds a rule with 149 repo-wide findings)
  contracts test                       101 files / 2208 — 24 new: the shipped template, the choice/kind and
                                       duplicate rules, the transition table, every field error
                                       `validateSurveyAnswer` names, the figures (null not zero, only
                                       commented responses labelled, a choice question tallied by its
                                       catalogued choices), and three fast-check properties — the NPS score
                                       is always (promoters − detractors)/answers with the buckets
                                       partitioning, every average sits inside the scale and every
                                       distribution sums to its count, and a summary quoting a whole comment
                                       is always accepted while an invented quotation is refused whole
  api unit (test/modules/restaurant)   13 files / 262 — 36 new: the survey scheduled at `complete` and at no
                                       other host action, carrying the instant the table closed; the send
                                       texting a link whose token appears nowhere in the row, and refusing
                                       `stale`/`missing`/`disabled`/`nothing_to_ask`/`no_contact`/`already`;
                                       the token’s 404 for four shapes; reading twice without spending;
                                       `expired` on a read and 410 on the answer, with the row settled and
                                       the refusal raised after the commit; one answer then 409; every field
                                       the template did not ask for named; answerable after the flag is
                                       switched off; the dashboard refused while it is off, `null` before
                                       anybody answers, recomputed from the answers, and its stale paragraph
                                       dropped; the analyser silent with no engine, with AI off, on prose and
                                       on a slow model, and told the comment and nothing else; the analysis
                                       written once; the sweep; the two job keys; and `AUTH-6`
  api unit (whole project)             430 files / 8035 (1 skipped), run alone — a suite fails to start a fork
                                       worker when two vitest runs share the machine, which is the
                                       recorded turbo-concurrency flake and not a test
  api integration (real PostgreSQL)    61 files / 1052 — `restaurant.integration` 26/26 including five new:
                                       one survey per visit with the redelivery inserting nothing (the
                                       `reservation_id` UNIQUE) and texting nothing twice; the answer
                                       recorded then refused, with the dashboard’s figures and its `unscored`
                                       comment; four CHECKs refusing the rows the schema refuses; the cascade
                                       when the booking is deleted; and erasure keeping the ratings while
                                       taking the words. The one failure in the full run
                                       (`services.integration`, an assertion about which of two ordering
                                       CHECKs fires on `now()`) **passes on this tree when the file is run
                                       alone** and fails on neither tree reliably; the diff touches nothing
                                       in `modules/services`
  format:check                         clean
  pnpm audit --audit-level=high        3 moderate, 0 high, 0 critical
  pnpm outdated                        only the recorded oxlint hold
  ```

  **Run by hand against a live `api-core`** (both migrations applied to the local PostgreSQL, `db:seed` run so the nine config rows and the `disabled` flag exist): a forged token, a malformed one and a missing one answer 404/404/400; the answer route refuses without an `Idempotency-Key`; a planted survey reads its questions, refuses a rating outside the scale naming `ratings.food`, records a good answer, **replays the same 200 on a retry with the same key** and answers 409 with a new one; a lapsed link **reads** `expired` and its answer is 410 with the row settled to `expired` and no `answered_at`; the two dashboard routes are 401 unauthenticated; and the token appears **nowhere** in the logs — `?t=` is redacted in the query string and in the body alike.

  **The self-review found three defects, two of them in this task’s own code, each fixed here with a mutation-checked test.** (1) A lapsed link was refused with “this survey has already been answered”, because the transition check ran before the expiry check — untrue, and the one thing a guest cannot act on. (2) The refusal now **settles the row and is raised after the commit**: thrown from inside the transaction it would have rolled its own settlement back (P58, which `ReservationService.confirm` learned about a lapsed hold). (3) The invitation was best-effort like every other notice in the module, so a failed enqueue left a row holding a link nobody would ever be given and the retry answered `already` for ever — it now **raises and the row is undone**, which is safe precisely because nobody holds that token yet. **And one defect older than this task, found only by running the flow:** every 410 this platform has returned since P19 answered `"code": "internal_error"`, because `CODE_BY_STATUS` maps eight statuses and never had `GONE` — an expired invitation, gift code, pay link, Q&A window and add-a-business verification link all told their client the platform had broken (q628). `'gone'` joins `ERROR_CODES` and the map, mutation-checked.

  **Not built, deliberately** — every P85d surface is TASK-085e’s (`Restaurants ▸ Surveys`, the `apps/web` answering page, the `apps/business` dashboard); there is no per-business template editor and no custom question, because no document names either; the survey has **no minimum cohort** (the figures are about the restaurant, and the same screen lists each response beside its booking, q626); and `WaitEstimator` still races the model instead of passing `options.timeoutMs`, which is recorded as q627 rather than changed in a prompt whose subject is elsewhere.
