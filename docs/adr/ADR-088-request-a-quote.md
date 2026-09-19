# ADR-088 — Request a Quote: projects, leads, quotes, response metrics and appointments

**Status** Accepted · 2026-09-19 · P80 · TASK-080
**References** PRD `SVC-1` (touching `INB-1`, `TAX-4`, `BIZ-5`) · PDD §4 (`services`), §5.2, §8.6, §21 ·
feature map §21, §24, §32, §40 · ADR-020 (permissions that gate keys), ADR-052 (venue bookings, the
`BUSINESS_THREADS` shape), ADR-078 (a model that ships unconfigured), ADR-079 (Review Before You Send, the
bounded synchronous model call), ADR-084 (settled on every touch) · PRD §12 q520–q531

## Context

Feature map §21 is five rows: a project questionnaire with photos and an AI service suggestion; sending to
one business or several (Nearby Jobs), with quotes, availability, comparison and messaging; a lifecycle
(save, status, hire, close/cancel, broadcast); response time, rate and quality with a Guaranteed program;
and appointments by calendar or URL. The Super Admin column adds category eligibility, a dynamic form
builder, lead-distribution rules, status taxonomy and provider integrations. No document states a number,
a status list or a rule for any of it.

The repository had named some pieces: the `raq` feature key (business audience, gated by
`permission.inbox.manage`), `TAX-4`'s category eligibility naming `raq`, `quote.expiry_days` (30), the
`business.lead` and `business.quote_reply` templates as placeholders, `BIZ-5`'s Request Quote button keyed
on a `raq` attribute (q122), and `BUSINESS_THREADS`, the port that puts a request into a business inbox.

## Decisions

### 1. A project is the consumer's; a lead is one business's copy of it

`service_projects` holds the consumer's request — category, title, description, answers, timing, budget, a
location label and a point, photos — and moves `draft → open → hired → closed`, or `cancelled`, or
`expired` (`canTransitionServiceProject`). `service_leads` is one row per business the project reached,
`UNIQUE (project_id, business_id)`, and moves `new → viewed → quoted → won | lost | declined | cancelled`
(`canTransitionServiceLead`). A standing quote per lead is revised in place (`revision`). Every move locks
the project, then the lead, and re-checks the transition under the lock.

**The questions a project was asked are frozen on it** beside its answers: an administrator's later edit
to the category's questionnaire never changes what an old answer meant. The questionnaire a project gets
is the most specific active one on its category's ancestor path (`service_questionnaires`, one per
category, audited and versioned); none anywhere asks nothing.

### 2. Who may receive a lead is `can('raq')` on the owner's plan, asked at the act

`raq` is a business capability, so the consumer's routes carry no `@Requires()` (waived `universal` —
asking for a quote is something every account may do) and the business's capability is asked
**service-side of each business the consumer names**: `EntitlementResolver.can({ userId: owner, audience:
'business', roles, categoryIds, country }, 'raq')`. One question answers the `services` flag, `TAX-4`'s
category rule and the plan in the pipeline's own order; nothing branches on a plan or a category (q521).
It is asked **when the consumer sends**, not only when the business switched leads on, so a rule written
or a plan lapsed since stops the next lead (the P61 rule). A throw is "not eligible".

Before it, the business's own switch (`service_settings.accepting_leads`) — so a business that turned
leads off reads `not_accepting` — and the consumer's own membership (`own_business`: sending oneself a lead
would count toward one's own response rate). The dashboard's routes carry `@Requires('raq')` on everything
that takes on work (switching leads or the calendar on, quoting, marking won, claiming a Nearby Job) under
`@WithBusinessCategoryContext()`; reading, declining, pausing and deciding an appointment already requested
carry none, so a business whose plan lapsed can still say no. The project's own category is checked
against the same step-3 rule when it is written and again when it is sent.

### 3. Distribution is a pure function; the unique key is the last word

`planLeadDistribution` takes the businesses the consumer named, their verdicts and the leads the project
already holds, and answers who is delivered (in the consumer's order, each once, up to
`services.lead_rules.maxBusinessesPerProject`) and why each other one is not (`not_accepting`,
`not_eligible`, `not_found`, `own_business`, `already_sent`, `over_limit`). Verdicts are computed before
the lock (P60); the plan under it. A resend adds businesses. **Nearby Jobs** is the other door: a project
the consumer opted in is offered to businesses whose pin is within `nearbyRadiusKm` of the work and whose
categories intersect the project's frozen category path (one `&&` on `category_path`), nearest first; a
business claims a lead up to `maxNearbyLeadsPerProject`, counted under the project's row lock. The work's
point is **rounded to three decimals** before it is stored and never shown to a business — a lead carries
the label the consumer wrote (q522).

### 4. Response time is measured, never reported; the metrics are recomputed

`first_response_at` is set once, by one conditional update, by whichever answer lands first: a quote, a
decline, or a message the business writes in the lead's inbox thread (a `message.sent` listener — the
thread is the conversation, so a business that answers by writing has answered). `computeResponseMetrics`
derives response rate and median response time from the rows over `services.metrics_rules.windowDays`,
leaving out an unanswered lead still inside `graceHours` and withholding figures below `minLeads`; nothing
is incremented (the P64 rule). **Guaranteed** is `guaranteeStanding` against `services.guarantee_rules`,
which has **no default**: nobody qualifies until an administrator writes the thresholds (q524). A quality
score is `null` until a scorer exists (q526).

### 5. Appointments behind a provider registry, held under a lock

A business's `appointment_mode` names a provider: `off`, `booking_url` (its own link; JEIGER holds no rows)
or `jeiger` (weekly windows in the listing's zone, a slot length, requests the business confirms). The
slots are `appointmentSlots`, laid through the hours engine's own `openingWindows` so a DST week keeps its
wall-clock times; a request is checked by `appointmentSlotRefusal`, the same rule, **under a per-business
advisory lock**, and a requested appointment holds its slot. A calendar integration is a further provider,
not a branch (q528). Booking re-asks `can('raq')` at the act; deciding is never gated.

### 6. Inbox, notices and the suggestion

Each lead is a `service_lead` thread through `BUSINESS_THREADS` (the consumer on the customer side, the
inbox team on the business side); quotes, hires, broadcasts and cancellations write system lines into it.
Notices go to `businessTeam` and never carry a price (six templates with copy, P80's migration fills the
two P09 placeholders). The service suggestion runs `services.suggest_prompt_key` through `AI_ENGINE`,
bounded by `services.suggest_timeout_ms`, over only the categories open to Request a Quote, and falls back
to the categories' names and synonyms (`suggestCategoriesByText`) for anything short of a parseable answer;
photos are not read by a model (q526).

## Consequences

- The Services Marketplace ships closed: the `services` flag is off, no business accepts leads until it
  switches them on behind `@Requires('raq')`, and no plan grants `raq` until the plan builder says so.
- `BIZ-5`'s Request Quote button is still keyed on a `raq` _attribute_ (q122) while leads need the
  business's switch; the two can disagree until q530 is decided.
- Photos are `service_project` media — private, visible to the consumer and to the inbox team of every
  business holding a lead — so `media_owner_type_check` was rewritten in its own migration (the P75 rule).
- No queue: expiry is settled on every touch (a business's lead list settles the projects it shows), and
  the metrics are read-time. A project nobody touches stays `open` in the table past its expiry, but no
  read and no Nearby Jobs query ever shows it as open.

## Alternatives rejected

- **`@Requires('raq')` on the consumer's routes.** Refuses every consumer at the plan step: the plan that
  sells `raq` is a business plan.
- **A stored response-rate counter.** Two writers (the quote path and the thread listener) and a sliding
  window make an incremented figure drift; a recomputed one cannot.
- **Matching Nearby Jobs by service-area polygons.** `service_areas` is the geo module's and no document
  says a service area bounds leads; the pin and a radius are a rule an administrator can read (q522).
