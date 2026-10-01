# ADR-139 — The registration form builder

- **Status:** Accepted
- **Date:** 2026-09-30
- **Task:** P100d · TASK-100d
- **Refs:** PRD `NET-1`, `RSVP-1` · feature map §27 row 3 ("registration form builder"), §14 rows 1 and 3 ·
  PDD §4 (`rsvp`, `profile`), §5.1 (`event_rsvp_settings`, `rsvps`), §21 · ADR-056 (RSVPs), ADR-103 (the `rsvp`
  queue's retention posture), ADR-112 (exports quoted with `csvCell`) · PRD §12 q263, q925–q929

## Context

P48 gave RSVPs four question types (`short_text`, `long_text`, `single_select`, `yes_no`) stored as JSON on
`event_rsvp_settings.questions_json`, with the answers on `rsvps.answers_json`, and decided that one optional
free-text question is the basic RSVP question while anything more is a _registration form_ sold as
`registration.forms` (q263). §27 row 3 asks for a builder with text, textarea, number, email, phone, dropdown,
radio, checkbox, multi-select and date fields, required and conditional fields and consent fields, and gives the
Super Admin "field types, max questions, sensitive-field restrictions, retention, export/consent permissions".

Three constraints shaped it: the previous release parses stored questions with P48's closed enum, so a rewritten
row breaks a rollback (`helm rollback` runs no migration); the dating module already decides where the four
sensitive profile fields may be collected (`profile_fields.region_rules_json`), and a second copy of that rule
could disagree with the first; and nothing in the RSVP module knows when an event ends.

## Decision

### 1. One list of fields replaces the four types — and old rows read as the new shape

`packages/contracts/src/registration-form.ts` holds the eleven `FORM_FIELD_TYPES` and the field schema (options
on the three choice types, a range on `number`, `maxSelections` on `multi_select`, `showWhen`, `sensitive`).
`RSVP_QUESTION_TYPES`, `RsvpQuestionSchema` and `RsvpAnswerSchema` are now these. P48's types are upgraded by a
`z.preprocess` on the way in (an old phone build still works) and by the entity's column transformer on the
way out of the database: `short_text`→`text`, `long_text`→`textarea`, `single_select`→`dropdown`,
`yes_no`→`radio` with the options `yes`, `no` — P48's stored answers are exactly those values.

**Nothing rewrites the JSON, and the writer uses the oldest vocabulary that can say it**: a field P48 could have
asked is stored under P48's name (`writeQuestion`), so while the new flag is off every row on disk is one the
previous release reads. An answer is a string (numbers and dates too), `true`/`false` for `checkbox` and
`consent`, or a list for `multi_select` (q926).

### 2. The rules are two pure functions, and the API only gathers their inputs

`validateRegistrationForm(fields, rules)` returns every problem (count, duplicate id, label length, per-type shape,
a type the region switched off, a condition that does not point _backwards_ at a real field and option, the
sensitive rules, the builder flag). `checkRegistrationAnswers(fields, answers, rules)` normalises an answer set
or refuses it with **a problem that always names its field** — the property test's acceptance. `RegistrationFormPolicy`
resolves the inputs once for the settings write, the RSVP and the settings read: `rsvp.max_questions`,
`rsvp.question_max_length`, `rsvp.answer_max_length` (P48's), `rsvp.form_field_types` and
`rsvp.form_sensitive_fields` (region), the `registration_form_builder` flag (no `gates`, asked in the service,
seeded off: off holds a form to what P48 could say, so switching it off takes no existing form away) and the
profile catalogue's region rule. Every unknown fails closed.

**A question saved unchanged is not re-judged** by the rules about its own content (label length, enabled
types, the builder flag, the sensitive rules): a capacity change resends the whole form, so a rule that changed
after the question was written — the flag turned back off, a type disabled, a new term — would otherwise stop its
organizer saving anything at all. New or edited questions, the count, ids and conditions are always judged
(found in self-review; `validateRegistrationForm(fields, rules, saved)`).

A required question left empty keeps P48's `answer_required`; every other refusal is `invalid` on `answers` with
`questionId` and `problem`. An answer to a question not asked — a condition unmet, or a sensitive category the
respondent's region refuses — is **refused, not dropped** (the profile module's "refused on write").

### 3. Sensitive questions declare themselves, stay optional, and follow the dating fields' regions

`rsvp.form_sensitive_fields` is the Super Admin's list: a category, whether forms may ask it, and its terms. A
label mentioning a term (whole words) must declare that category in `sensitive` (`sensitive_undeclared`); a
declared category must be allowed and is never required. The four dating categories are additionally refused
wherever the profile catalogue does not offer that field: the RSVP module asks the new narrow profile port
`SENSITIVE_FIELD_REGIONS.offeredIn(country)` rather than reading `profile_fields` (q925). The organizer's region
governs the write; the respondent's governs the answer — `restrictedQuestionIds` on the settings view names the
questions this viewer will not be asked, and an answer to one is refused.

### 4. One export carries answers, and only for the roles the policy names

`GET /events/:eventId/attendees/answers/export` (`AnswersExportService`) is the only file with an answer on it:
one row per Going/Maybe RSVP, one column per question, cells made inert (`toCsv`), audited with counts only.
`rsvp.answers_export` names which event roles may download it (`editor` by default; `host` is a config write)
and whether a sensitive question's column goes on it (`false` by default — the column is left off). A role the
policy leaves out is `export_not_permitted` (403), no role is the usual 404. The broadcast audience export
(ADR-112) and the network member export (ADR-137) carry no answer and are unchanged (q927).

### 5. Retention counts from the event's end, asked of the event module

`rsvp.answer_retention_days` has **no default** (ADR-103's posture: §27 names no period). When set, the
`answer-retention` job on the `rsvp` queue (its own scheduler, `rsvp.answer_retention_cron`) finds candidate
events by **its own** deadline — an event cannot end before its RSVPs close — keyset-paged, asks
`EVENT_RSVPS.factsFor` for each, and clears `answers_json` on the RSVPs of an event that ended more than that many
days ago (one CTE-counted `UPDATE`). An event that no longer exists is anchored on its deadline. The RSVP and the
form stay (q928).

## Consequences

- The form, the answers and the rules are one contract web and mobile can ask before submitting; no migration
  was needed — both columns were already JSON arrays. **TASK-100j** built the screens and found the rules had no
  route: `GET /events/:eventId/rsvp-settings/form-rules` (editors only) answers them for one organizer, with the
  region folded into each sensitive category's `allowed` so `formRulesOf` needs no region of its own (q943).
  Answering shares `registrationAnswersOf` (what is asked, never a hidden question's value) and
  `answerRefusalOf` (the question a refusal names) between the web and the phone (q944–q946).
- A rollback is safe while `registration_form_builder` is off. Once it is on, rows with the new types exist and
  the previous release's clients cannot parse those events' settings: turning the flag on is a forward-only
  step for the forms written under it.
- A keyword list is not a classifier: "Will you race in the 5k?" must declare `ethnicity` or be reworded, and a
  sensitive question phrased in words nobody listed is not caught (q925).
- A consent's text is not versioned beside the answer; an organizer who edits it changes what earlier ticks
  appear to have agreed to (q929).

## References

`packages/contracts/src/registration-form.ts`; `apps/api/src/modules/rsvp/forms/*`;
`apps/api/src/modules/profile/directory/sensitive-field-regions.*`; tests
`packages/contracts/test/registration-form.test.ts`, `apps/api/test/modules/rsvp/registration-forms.test.ts`,
`apps/api/test/integration/rsvp.integration.test.ts` ("registration forms (P100d)").
