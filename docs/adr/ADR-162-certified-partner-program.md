# ADR-162 — Certified Partner Program: programs, audits, referred jobs and the commission engine

- **Status:** Accepted
- **Date:** 2026-10-04
- **Task:** TASK-106a (the API and the commission engine; billing is TASK-106b, affiliates 106c, data
  licensing 106d, syndicated and email ads 106e, the consoles 106f, the dashboard and web 106g — the dashboard; the web badge and estimate 106o since the 2026-10-05 split —, the
  phone 106h)
- **Refs:** PRD `MON-3` ("Certified Partner Program"), `MON-1` (every fee a `fee_schedule` row) ·
  feature map §39 row "Certified Partner Program" · PDD §4 (`monetization`: "partner programs"), §13 ·
  ADR-088 (Request a Quote), ADR-121 (attribution, `partner_id`) · PRD §12 q788 (updated),
  q1095–q1101 (new)

## Context

Feature map §39 describes a RepairPal-style program. A service business applies for certification,
pays a monthly membership, accepts referred jobs and reports what each was worth. The Super Admin
side is a "program builder per category (criteria, audits, badge), membership fee, referral
commission engine (% of job revenue or fixed fee), fair-price estimate tool config, payout/claw-back,
dispute".

Three parts were already in place:

- `referral_commission` was already a fee stream. P26 catalogued it, and `FEE_STREAM_CATALOGUE` files
  it under `MON-3`.
- `fee_schedule` already has a `partner_id` that ranks first. No flow named a partner (q788).
- Request a Quote (P80) already sends leads to service businesses. A business marks a lead `won`, and
  `service_lead.updated` announces it.

Nothing defined a program, a referral, or how a commission changes after it is first reported.

## Decision

### 1. A program belongs to one category; only an audit certifies

- **One program per category** (`certified_programs.category_id` unique).
  - The program carries criteria: keys an audit cites, 1–20 of them.
  - It carries a badge label and fair-price ranges, one per job key and country, in that country's
    currency.
  - Its lifecycle is `draft → open ⇄ closed` (q1097).
  - The criteria are frozen once the program opens.
- **A certification** is one business's application. It moves `applied → under_review → certified ⇄
suspended`, with `rejected`, `revoked` and `withdrawn` as terminal states.
  - A partial unique index allows one live row per business and program.
  - Applying again creates a new row.
- **Applying is checked at the act.** The checks are:
  - the `certified_partners` flag (§29 sells no tier, so it is a flag with no gates, q543's shape);
  - an `open` program;
  - the listing having the program's category on one of its category paths;
  - `@Requires('raq')` at the route, because a member is paid in Request-a-Quote leads.
- **`certify` needs the latest audit to pass every criterion.**
  - An audit names each criterion exactly once (`certificationAuditIssue`).
  - Audits are append-only, enforced by triggers.
- **The badge is `certified`** in `BUSINESS_BADGES`.
  - The business module asks through `CERTIFIED_BUSINESSES`, a port it injects `@Optional()`, so
    `PartnersModule` is `@Global()` for that one export.
  - It is answered per request and never stored, so a suspension removes the badge at once (q1101).

### 2. A referral is a won lead in the program's category path

`service_lead.updated` with `change: 'won'` opens one `referral_jobs` row when all of these hold:

- the business is `certified` in a program;
- that program's category is the lead's category or one of its ancestors (`referringProgramOf` picks
  the most specific one);
- the flag is on.

The lead's category comes from services' `BUSINESS_LEADS.get`. The listing's country comes from
`SERVICE_PROVIDERS`.

`UNIQUE (lead_id)` is the last word on a redelivery. The listener runs in `api-worker` alone
(`PartnersJobsModule`). See q1098.

### 3. The commission engine: terms fixed at the first report, steps appended after

- **The first report resolves the fee.**
  - It calls `FEE_ENGINE.resolveFee` with stream `referral_commission`, the **program as
    `partnerId`**, the listing's country as the region and the instant the lead was won as the date.
  - It copies the winning row's terms onto the job (`fee_terms_json`, frozen by a trigger). This is
    the gifts rule: a later schedule edit cannot reprice a job that has already been agreed.
  - No row, or a row in another currency, fixes the job unpriced (q1095).
- **`referralCommissionOf(terms, value)`** applies the row (pct, fixed or tiered, with `min`/`max`).
  It then **caps the result at the value**, so a commission never exceeds the job (q1096).
- **Every change is a step.** A revised value, or a dispute upheld with a corrected value,
  recomputes the target under the fixed terms. `commissionStepTo(charged, target)` then appends one
  `charge` or `clawback` entry for the difference.
  - Entries are append-only.
  - Their net is always what the job owes now.
  - A claw-back can never exceed what was charged.
  - The contracts suite proves all three by property test.
- **Disputes.** `reported → disputed`, raised by the member with a reason. The value is frozen while a
  dispute is open. An administrator answers:
  - **upheld** with a corrected value (zero waives the commission), which appends a claw-back;
  - **rejected**, which leaves everything unchanged.
  - The answer is audited and needs `permission.finance.manage`.

### 4. No money moves here

A commission entry is what a member owes; it is not a ledger row. TASK-106b collects the membership
fee and the net of the month's entries on one statement charged to the business's billing member, and
writes the `transactions` rows. Until then a claw-back reduces the amount owed and is never a refund
(q1099).

## Consequences

- `partner_id` is used for the first time. Before 106c's registry exists, it names a program id. That
  is the nullable, FK-less dimension q788 anticipated. 106c decides whether a program is pointed at by
  a partner row instead.
- A program can be priced in three ways, without code:
  - a global or region `referral_commission` row prices every program;
  - a row keyed on the program prices that program alone;
  - an absent row prices nothing.
- A member's staff appear only as `applied_by` and `reported_by`. Erasure detaches them, because the
  standing and the money owed are the business's (`retained`, not `removed`).
- The fair-price read is public, and only for an `open` program. It names no member and no criterion.
- TASK-106o: the port also answers `certifiedProgramsAmong` (each member's programs with their badge
  labels), so the listing and its search cards show the program's label; search decorates per page
  and never indexes the badge, keeping "answered per request" true on every surface (q1101, q1138).
- TASK-106h: the phone shows the same label on its listing and search cards and the same ranges
  beside Request a quote; the two rules a second copy could get wrong — what `certified` reads as and
  which programs' ranges are shown — are contracts' `businessBadgeWords` and `fairPricesShown`, which
  the web now calls too (q1147).
- Open questions: q1095–q1101.
