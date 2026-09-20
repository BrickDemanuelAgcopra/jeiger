# ADR-091 — Business Q&A, and an AI answer that has to cite its sources

**Status** Accepted · 2026-09-20 · P83a · TASK-083a
**References** PRD `QA-1` (touching `TAX-4`, `NOT-1`, `TS-1`, `TS-2`, `AUTH-6`, `AI-1`) ·
PDD §4 (`content`), §5.2, §21 · feature map §20, §29, §32, §38, §40 ·
ADR-023 (`CATEGORY_ELIGIBILITY_KEYS` is `TAX-4`'s five and refuses any other key),
ADR-029 (one review per person; a helpful count you cannot move for yourself),
ADR-034 (`AI_ENGINE`'s four gates; a prompt row carries its own `feature_key`),
ADR-058 (P50's post statuses, tombstones and the second-reader report),
ADR-090 §4 (a report with no second reader) ·
PRD §12 q556–q563

## Context

Feature map §20 is two rows and one PRD id. The first names the capability — "ask/answer question,
multiple answers, helpful votes, follow question, new-answer notifications, report Q/A, owner indicator" —
and gives the Super Admin "Enable by category, permissions, limits, voting, templates, moderation, role
labeling". The second is "AI business Q&A (RAG over business data & reviews)" with "RAG settings".

None of it existed. There was no `qa` module, no `business_questions` table and no `QA_*` token anywhere;
`modules/content/README.md` had said "`QA-*` is P83's" since P22. Three things earlier prompts had
reserved for it did exist: the `reviews_content.qa_answer` notification template, catalogued as a
placeholder since P09; `AiEnginePort.embed`, whose docstring names P83 as its first caller; and the admin
nav's **Content ▸ Q&A** node, which named `TASK-083`.

No document states a number. Not how many questions a person may ask in a day, not how long a question may
be, not how many answers ride on a question in a list, not how much of a review a model should be shown.

TASK-083 also carried `SRCH-2` and `SRCH-4`. It is split into four by PRD id (`Pending_Tasks.md`); this
ADR is `QA-1`'s alone.

## Decisions

### 1. Q&A lives in `modules/content`, and is business-scoped

PDD §4 line 86 files `QA-*` under **content**, beside reviews, and that placement pays for itself twice:
the RAG grounding needs review text, which the same module already owns, so no port is needed for it; and
a question is content, so `permission.content.moderate` is already the right permission and
`CASE_ENTITY_TYPES` already contains `qa`.

`QA-1` says "Business Q&A", so the tables carry a `business_id` rather than the `entity_type`/`entity_id`
pair `reviews` uses. §20's _title_ says "Ask the Community", but its only row is the business one, and a
polymorphic subject nothing asks for would be a requirement nobody wrote (q556).

### 2. "Enable by category" is Q&A's own rule, not `TAX-4`'s

`CATEGORY_ELIGIBILITY_KEYS` is a closed narrowing of the five capabilities `TAX-4` names — RAQ,
reservations, portfolio, receptionist, venue — and its header says a rule naming any other key is refused
at the boundary. Q&A is not among them, and feature map §29's entitlement matrix sells no Q&A tier at all,
so a sixth feature key would refuse **every** account at `can()`'s `plan` step rather than gate anything by
category: the q543 trap, one prompt later.

So Q&A owns its rule: `qa.enabled_categories`, a global config row of category ids, matched against the
listing's category paths by `qaCategoryAllows` in `@jeiger/contracts`. Its semantics are deliberately
`evaluateCategoryEligibility`'s, so an operator who has learnt one has learnt both — an empty list is no
rule, a non-empty list is an allow-list matched anywhere on the path, and a business whose category the
server could not establish is refused (q557).

**Reading needs the flag and the listing's visibility; writing needs the category too.** Turning a category
off stops new questions and leaves the answers people already gave readable, which is the only reading of
"enable by category" that does not delete content as a side effect of a settings change.

### 3. Two flags, both gating nothing, both asked in the service

`business_qa` and `ai_business_qa`, seeded off. Two rather than one because they fail differently: a vendor
incident is a reason to stop sending review text to a model and not a reason to stop people answering each
other's questions.

Both carry an empty `gates` list, because §29 sells no Q&A tier — and per P82b **a flag with an empty
`gates` list has nobody to ask it**, so each is read with `FlagsService.isOn()` in the service, the
`AdServerService` precedent. Every mutating route is therefore waived `universal` in
`requires-sweep.e2e.test.ts`, the reasoning the reviews, collections and follows waivers already record.

### 4. The AI answer is waived `ai-prompt`, a new reason

`POST /businesses/:businessId/qa/ai` carries no `@Requires()` either, but for a different reason and it
gets its own: **the gate is the `ai_prompts` row's own `feature_key`**, which `AiService` asks `can()`'s
six steps with before any provider is reached (ADR-034 §1). A route-level key would be a second gate an
operator editing the prompt could not see, and the two would disagree the first time somebody changed one.

The reason has teeth the same way `wallet` and `device` do: a route waived `ai-prompt` must be
authenticated, and its controller must **say** it runs through `AI_ENGINE`. A route that stopped running a
prompt and kept the waiver fails the sweep rather than quietly becoming ungated.

### 5. An answer that cites nothing is not returned

`parseRagAnswer` takes the completion and the sources that were actually supplied, and answers `null` for
text that is not JSON, JSON of the wrong shape, an empty answer, **and an answer whose citations name no
supplied tag**. That last case is the point: a model asked to ground itself will occasionally cite a
plausible-looking tag it invented, and an answer grounded in an invented source reads exactly like a real
one.

Unknown tags are _dropped_ rather than failing the whole answer — a model that cites `R1` and `R9` when only
`R1` exists did find a real source — but an answer left with no citation at all is refused, and the route
answers `available: false`.

Sources are tagged `L1`, `A1`…, `R1`… rather than by id, because an id is a 36-character string a model has
to reproduce exactly to be understood and one mistyped character makes an answer uncitable.

**Every way this can fail collapses to one `available: false`**: switched off, no registered prompt,
refused, slower than `qa.rag_timeout_ms`, prose instead of JSON, or citing nothing. There is nothing a
reader could do about any of them, and six ways of saying "no AI answer" is six things a client has to
render.

There is **no vector search here**. `SRCH-2`'s embeddings are TASK-083b's, and a business's own page is
small enough that "everything it says, most helpful first" is the whole corpus — retrieval over a few dozen
paragraphs is a `LIMIT`, not an index.

### 6. The grounding is public text, and nothing about a person

The listing's own words, the answers already given about it, and its reviews — §20's two sources plus the
one it implies, because a question somebody has already answered should be answered the same way twice.
`BUSINESS_QA.grounding` carries no owner name, no contact address and no phone number, though the row has
all three: a model is asked what a business says about itself, and a completion quoting the owner's mobile
number would be a disclosure nobody asked for.

The listing block is excerpted **per line** rather than per block, and that is not a detail: the block ends
with the opening hours, and a thousand-word history would otherwise push out exactly the fact most
questions need. `qa.rag_grounding.reviews: 0` switches review text off entirely without switching the
feature off, which is how a deployment that considers reviews too sensitive to send to a vendor keeps the
rest (q561).

### 7. A report has no second reader

P50 gave event comments and group discussions a queue for the _organizer_, who moderates their own event.
A question is **about** the business, so a queue on the business's own console would let the subject of a
complaint decide what stays visible. Q&A reports therefore go to Trust & Safety alone through
`TRUST_REPORTS`, there is no `business_qa_reports` table, and the only way a Q&A post comes down is
`trust.action` `remove_content` or the Super Admin console (q558).

`CASE_ENTITY_TYPES` already contained `qa`, so nothing widens a catalogue and no CHECK has to be rewritten
(P75's rule). One type for two tables means the enforcement listener resolves the kind by lookup; splitting
it into `qa_question`/`qa_answer` would need a migration that drops and re-adds a constraint on every
existing database to save one query.

### 8. The author's label is derived, and it is the role's, not a job title

§20's "owner indicator" and "role labeling" are resolved from `RbacService.assignmentsAt(businessId)` —
everyone holding a role at this listing **right now** — rather than from a column written when the answer
was. A frozen label keeps calling somebody "Owner" after they have sold the business, which is the one
direction in which a wrong label misleads a reader about who is talking (q560). The cost is one query per
page, and a failed role read leaves an answer unlabelled rather than taking a public page down.

The label is the role's catalogue label, never `user_roles.job_title`: a job title is free text a business
writes about its own staff, and "Independent Reviewer" beside an answer on the business's own page would be
a claim JEIGER made on its behalf.

### 9. Erasure tombstones, where reviews delete

`ReviewDataRightsContributor` deletes a person's reviews, because a review is one person's account of what
happened to them and nothing hangs off it. A Q&A post is the other case: a question is the root of other
people's answers. So both become bodiless tombstones with `author_id` set to null — which is what the
nullable column was created for, and what `deleted` already means. Votes and follows are deleted outright,
with every counter they were holding up recomputed in the same transaction.

### 10. Counts are recomputed; the helpful count is the one exception

`answer_count` is rebuilt from the published rows in the write's transaction, the
`ReviewStore.recomputeAggregate` arrangement: an increment is wrong the first time an answer moves to
`removed`, and wrong in a way nothing detects. `helpful_count` moves by ±1 beside the vote row that caused
it, exactly as `review_votes` does, and `recountHelpful` exists for the erasure path and for the
integration suite that proves the two agree.

## Consequences

- Four tables, thirteen routes, one new cross-module port (`BUSINESS_QA`), one new waiver reason, two flags
  and five config rows. No new feature key, no new permission, no new `CaseEntityType`, no catalogue
  widening and therefore no CHECK-rewriting migration.
- **Q&A ships off.** `business_qa` is seeded off and `ai_business_qa` with it; `qa.rag_prompt_key` names
  `qa.business_answer`, which — like every prompt key — ships unregistered, so the AI answer is unavailable
  until an operator writes and activates a prompt.
- `ContentModule` exports nothing new. A module that wants to read a question does it over HTTP.
- The `reviews_content.qa_answer` template gains copy, a `deep_link_tpl` that is a **path**
  (`QA_DEEP_LINK_TEMPLATES.question`, not a `{{qaUrl}}` variable — q541), and an `isAsker` flag so one
  template says two sentences.
- `apps/web`'s `/biz/[slug]/qa` and `/biz/[slug]/qa/[questionId]` are now a contract between the seeded copy
  and a route that does not exist yet. TASK-083d builds them.
- Two things only a real database found: the four entities were missing from `ENTITIES`, so every
  `getRepository` call would have thrown in production while the boot test stayed green; and the listing
  half of the grounding was not excerpted at all.

## References

- PRD `QA-1`; PRD §12 questions 556–563
- PDD §4 (`content` owns `QA-*`), §5.2, §21
- Feature map §20 (Ask the Community / Business Q&A), §29, §32, §38, §40 (Content ▸ Q&A)
- ADR-023 (per-category eligibility), ADR-029 (reviews and helpful votes), ADR-034 (the AI port's gates),
  ADR-058 (community post statuses and tombstones), ADR-090 (a report with no second reader)
