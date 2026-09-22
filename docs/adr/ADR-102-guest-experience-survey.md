# ADR-102 — The guest experience survey: three columns read literally, and a model that must show its working

- **Status:** Accepted
- **Date:** 2026-09-22
- **Prompt:** P85d · TASK-085d
- **PRD:** `REV-3` · **Feature map:** §16 row 8, §22, §32, §38, §40 (`Restaurants ▸ Surveys`) · **PDD:** §4 `restaurant`, §5.2, §21
- **Supersedes nothing.** Extends ADR-089 (reservations, the waitlist and the kiosk, whose completed visit is the trigger), ADR-054 (the bearer-token recipe), ADR-034 (the AI kill switch) and ADR-099/ADR-100 (the two prompts before this one that send other people's words to a vendor).

## Context

Feature map §16 has one row for this and it is the whole specification:

> "Guest experience survey (food/drinks/service/staff/NPS/custom questions, SMS
> delivery, AI sentiment/summary) | Answer | View dashboard | Survey templates,
> question library, model settings"

`REV-3` names it in half a clause ("guest experience survey with AI sentiment").
The PDD says nothing at all. So most of this prompt was deciding what **not** to
invent, and the three columns turned out to answer more than they look like they
do.

Both halves it needs already exist. The completion signal is
`reservations.status = 'completed'` with `closed_at`, written by
`ReservationService.hostAction('complete')`; and `RestaurantAnnouncer` already
reaches a guest by SMS through `NotificationsService.trigger` with the sealed
phone from the booking.

## Decision

### 1. The three columns decide the shape, and one of them removes a whole screen

**Consumer: "Answer." Business: "View dashboard." Super Admin: "Survey
templates, question library, model settings."**

Read literally, the business **authors nothing**. So the questions are a config
row — `survey.template`, region-scoped, resolved through the ladder and edited in
Central Settings like every other product rule — and there is no per-business
editor to build. That is the difference between reading the document and
assuming: a per-business template would have been the obvious guess, it would
have been a table, a settings service, a dashboard screen and a `@Requires()`
decision, and **no document asks for any of it**.

"Custom questions" therefore means questions in the platform's own library that a
template includes. The shipped template is §16's four aspects and the NPS
question, with **no custom questions**: the four and the NPS are the row's own
words, so they are a default rather than an invention, while a custom question
names nothing and ships empty (ADR-094 §5's argument for a missing lever over one
that does nothing).

### 2. No feature key, and a flag that gates none

§29's entitlement matrix lists forty-odd capabilities and **not this one**. §39
calls the survey a monthly restaurant add-on, which is a revenue idea rather than
an entitlement cell, and P83a's rule settles the rest: a feature key no plan
grants does not restrict anything — it refuses **every** account at `can()`'s
`plan` step, paying ones included (q543's shape, now the fourth sighting).

So no key is added. The capability is the `guest_survey` flag, whose `gates` list
is empty, which means nobody asks it at `can()` — so the **service** asks it
(`RestaurantCapabilities.surveyFlagOn`), the arrangement P82b wrote down after
finding a flag with an empty `gates` list that nothing ever consulted. Its own
flag rather than `restaurant`'s, because an operator stopping surveys must not
have to stop reservations to do it.

The flag is asked **where it decides something**: at the send, and on the venue's
dashboard. It is deliberately **not** asked on the guest's routes. Turning the
capability off must stop new sends, not strand somebody holding a link they were
texted an hour ago — P83a's rule about a category that stops new content without
hiding what people already wrote.

### 3. The link is the identity, and reading never spends it

ADR-054's recipe unchanged: 256 bits from the CSPRNG, base64url, only the
SHA-256 stored, `?t=` (already in `SENSITIVE_KEYS`, so pino and OTel redact it
without being told), `@Public()` plus the token-guessing throttle bucket, and
`@RequiresIdempotencyKey()` on the answer so a retry over a patchy connection
replays the 200 rather than earning a 409 for something the guest did once.

The refusal order is P46's, with one difference that matters: **reading never
spends**. A forged, unknown or malformed token is 404; an expired link still
_reads_ and says `expired`, because a guest who opens it late should be told so
rather than fill in a form that will be refused; only the **answer** is 409
(`survey_answered`) or 410 (`survey_expired`), and both are re-checked under the
row lock, so two submits end as one 200 and one 409 (P47).

### 4. SMS and email, and no push at all

§16 says SMS delivery; email is here because a guest who left an address and no
usable number would otherwise be asked nothing. There is **no push and no inbox
channel**, and that is a decision rather than an omission: the two things a push
could carry are both wrong. A token in an `inbox_items` row is exactly what
`settlement-copy.ts` exists to avoid, and a path-only deep link needs a
signed-in page — which does not exist, because the person who ate the meal is
often not the account that booked the table.

The consequence is stated rather than hidden: a booking carrying neither a number
nor an address is answered `no_contact` and no survey row is created. A
`{ userId }`-only recipient would be refused `no_address` by the engine (q247),
and a silent log line in the notification module is not an answer a caller can
act on.

### 5. Two model calls, four switches, and a summary that must show its working

Sentiment labels **one comment**; the summary describes **a venue's recent
comments**. Both run in `api-worker`, never on a read path — a model call per
dashboard view is a cost nobody decided (`WaitEstimator`'s rule about public
reads). The answer enqueues the analysis; the summary is additionally bounded by
`survey.summary_min_interval_minutes` and `survey.summary_min_responses`, so ten
answers arriving together produce one paragraph and a venue with three comments
produces none.

Four independent switches, **three of which ship closed**: the `guest_survey`
flag is `disabled`, and `survey.sentiment_prompt_key` and
`survey.summary_prompt_key` both name prompts **nobody has written**.
`ai.enabled` is the fourth and defaults to `true` — P85b's correction, repeated
rather than glossed, because a reader counting four closed doors would be
counting one that is open.

This is q610's and q616's family and one step milder than either: a survey
comment is written by a guest, for the restaurant, in answer to a question the
platform asked — the one case in the family where the author knows their words
are being collected. What they are not told is that a model may read them, which
is why the switches ship closed and q625 records the question.

The model is told the words and the numbers and **nothing about the guest**: no
name, no number, no account id, no booking code. Everything that can go wrong —
off, unregistered, refused, slow, prose instead of JSON — records nothing, and
the dashboard counts the comment `unscored`, which is a fact a reader can act on.

**A summary is refused whole if it quotes words no guest wrote.** P85b's evidence
rule applied to a paragraph: every double-quoted span must appear verbatim in one
of the comments the model was shown, compared with whitespace and case normalised
because a model re-types a quotation rather than copying bytes. Dropping the
quotation and keeping the sentence would leave an assertion with its evidence
removed, so one invented quotation refuses the lot.

### 6. The figures are arithmetic, and `null` is not `0`

`summariseSurveys` is a pure contracts function, recomputed from the rows and
never incremented (P64), property-tested with `fast-check`: the NPS score is
always `(promoters − detractors) / answers`, every average sits inside the scale,
and every distribution sums to its count. With no answers each figure is **`null`
rather than `0`** — a restaurant shown `0.0 / 5` because nobody has answered yet
is being told something untrue (P85b's rule, third sighting).

Two things it deliberately does **not** do. There is **no minimum cohort**:
`rsvp.insights_min_cohort` exists because those figures are about _people_, while
these are about the restaurant, answered by guests it booked and served, and the
same screen lists each response beside its booking — a k-threshold over the
averages would suppress nothing that is not already one click away. And a
response with no comment is **not counted as neutral**: a guest who rated four
stars and wrote nothing is silent, and folding them into a sentiment
distribution would make every venue look neutral.

### 7. The template is frozen on the row

`guest_surveys.template` holds the survey **as it was asked**. An administrator
editing `survey.template` this morning must not change what last week's link
asked, or the dashboard would tally answers under questions nobody saw — P67's
rule about storing the deciding input on the row at creation, and the reason
`validateSurveyAnswer` takes the row's template rather than the current config.

### 8. Where the work runs, and what it shares

The send is a delayed job on the **existing** `restaurant` queue, carrying the
`closed_at` it was scheduled for and re-checking it against the row (P47) — and
keyed on both, because `QueueService.add` turns the idempotency key into BullMQ's
job id and BullMQ silently ignores an `add` whose id exists (P82a). Idempotence
of the send itself is the `reservation_id` UNIQUE: a redelivery inserts nothing,
the token minted a moment earlier is discarded unstored, and nothing is texted
twice.

Expiry is folded into the **existing** hold sweep rather than given a schedule of
its own: both are bookkeeping, an expired link is already refused by its
`expires_at`, and a second cron would buy nothing.

It is scheduled directly from `hostAction`, not from a listener on
`reservation.updated`. Both halves belong to this module, and a consumer would be
one more blocking read parked on the `streams` connection (q432) for a decision
that never leaves one file.

### 9. Erasure keeps the venue's figures and takes the person's words

A survey is about the restaurant. Deleting the row on erasure would silently
revise a venue's published averages when somebody closes their account, so the
account link, the free text and the label a model put on that text are removed
and the ratings stay, detached — exactly what a reservation does. `AUTH-6`'s
export carries the answers with the questions that were asked.

## Consequences

- **A survey is answerable by whoever holds the link**, including somebody the
  guest forwarded it to. That is the same trade every bearer link in this
  repository makes, and the alternative — a signed-in page — would exclude the
  most common case, a booking made by one person for a table of four.
- **The venue sees each answer beside its booking**, with the guest's name and
  the reservation code. Making that anonymous would be theatre while the same
  screen links to the booking; whether an anonymous mode should be offered
  instead is q626.
- **Nothing is sent until an operator turns the flag on**, and nothing reaches a
  vendor until somebody writes two prompts. A fresh deployment has the feature
  and uses none of it.
- **`survey.delay_minutes`, `survey.expiry_hours` and the three summary bounds
  are working defaults nobody has chosen** (q624), in the ADR-089 tradition for
  this module.
- The sentiment vocabulary gained a CHECK of its own in the plain
  `col IN (${list(CATALOGUE)})` form, because `check-catalogues.test.ts` watches
  only that shape — a rule worth knowing before folding a vocabulary into a
  compound constraint.
- `openGuestContact` was extracted from `ReservationService`: two things now
  reach the same guest through the same two sealed columns, and "which AAD, and
  what on failure" is exactly the decision a second copy could make differently
  (P56).

## References

- PRD `REV-3`; PRD §12 q624–q627
- Feature map §16 row 8, §22, §32, §38, §40
- PDD §4 `restaurant`, §5.2 (`guest_surveys`, `guest_survey_summaries`), §21
- ADR-089 (the Restaurant Suite), ADR-054 (the token recipe), ADR-099/ADR-100
  (the two prompts that send other people's words to a vendor), ADR-101 (a
  model's judgement and a person's overriding it)
