# `monetization/partners` — the Certified Partner Program

**PRD areas:** `MON-3` · **Implemented by:** P106a · TASK-106a · **Source of truth:** feature map §39,
PDD §13, ADR-162

A service business is certified in a category's program after an audit. Each Request-a-Quote lead it
wins in that category becomes a **referred job**, and the job's reported value owes a **referral
commission**.

## Shape

| Piece                      | What it owns                                                                                                             |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `CertifiedProgramsService` | `certified_programs`, `certifications`, `certification_audits`; applying, withdrawing, audits, decisions; the badge port |
| `ReferralJobsService`      | `referral_jobs`, `referral_commission_entries`; opening a job from a won lead, reports, disputes, resolutions            |
| `ReferralJobsListener`     | `service_lead.updated` → `openFromLeadEvent`; registered by `PartnersJobsModule` in `api-worker` alone                   |
| `PartnersStore`            | every SQL statement                                                                                                      |

## Rules worth knowing before changing anything

- **The commission engine is in contracts.** `referralCommissionOf` caps the fee at the value, and
  `commissionStepTo` turns a new target into one appended entry. Both are property-tested. The service
  only decides which terms apply and when.
- **Terms are fixed at the first report.** The `referral_commission` row is resolved with the
  program as `partnerId` and copied onto the job. A trigger refuses any later change. An unpriced job
  stays unpriced.
- **Nothing is edited.** Audits and commission entries are append-only (triggers on `UPDATE`,
  `DELETE` and `TRUNCATE`). A revised value is a new entry.
- **No money moves here.** TASK-106b collects the net on a monthly statement and writes the ledger.
- **The flag `certified_partners` is asked only when something begins**, that is, when a business
  applies or a job is opened. Withdrawing, reporting and disputing are never gated.
- **Cross-module facts come from ports, before any lock:** `SERVICE_PROVIDERS` (categories,
  country), `BUSINESS_LEADS` (a lead's category), `CategoryService.ancestors`, `FEE_ENGINE`.

## Boundary rules

- Other modules ask `CERTIFIED_BUSINESSES` (exported by this `@Global()` module) and never read these
  tables.
- Admin routes carry `@AdminOnly()` and name their permission:
  - `permission.services.read` / `.manage` for programs, applications and audits;
  - `permission.finance.manage` to answer a dispute.
- Every admin write is audited in its own transaction.
