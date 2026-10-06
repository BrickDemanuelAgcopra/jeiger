# `monetization/partners` — the Certified Partner Program

**PRD areas:** `MON-3` · **Implemented by:** P106a · TASK-106a, P106b · TASK-106b · **Source of
truth:** feature map §39, PDD §13, ADR-162, ADR-163

A service business is certified in a category's program after an audit. Each Request-a-Quote lead it
wins in that category becomes a **referred job**, and the job's reported value owes a **referral
commission**.

## Shape

| Piece                          | What it owns                                                                                                                                                 |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `CertifiedProgramsService`     | `certified_programs`, `certifications`, `certification_audits`; applying, withdrawing, audits, decisions; the badge port                                     |
| `ReferralJobsService`          | `referral_jobs`, `referral_commission_entries`; opening a job from a won lead, reports, disputes, resolutions                                                |
| `ReferralJobsListener`         | `service_lead.updated` → `openFromLeadEvent`; registered by `PartnersJobsModule` in `api-worker` alone                                                       |
| `PartnersStore`                | every SQL statement                                                                                                                                          |
| `PartnerStatementsService`     | `partner_statements`, `partner_membership_months`, `partner_statement_lines`; the hourly run (raise, charge, reconcile), pay-by-hand, settlement, `past_due` |
| `PartnerBillingAccountService` | `partner_billing_accounts`: the billing member; the statement reads                                                                                          |
| `PartnerPaymentListener`       | `partner.payment.updated` → `settled`; in both roots (one consumer group)                                                                                    |
| `PartnersProcessor`            | the `partners` queue's `partner-billing` job (`partners.billing_cron`), `api-worker` alone                                                                   |

## Rules worth knowing before changing anything

- **The commission engine is in contracts.** `referralCommissionOf` caps the fee at the value, and
  `commissionStepTo` turns a new target into one appended entry. Both are property-tested. The service
  only decides which terms apply and when.
- **Terms are fixed at the first report.** The `referral_commission` row is resolved with the
  program as `partnerId` and copied onto the job. A trigger refuses any later change. An unpriced job
  stays unpriced.
- **Nothing is edited.** Audits and commission entries are append-only (triggers on `UPDATE`,
  `DELETE` and `TRUNCATE`). A revised value is a new entry.
- **Money moves only through `PARTNER_BILLING`** (P106b). A statement is one per certification, UTC
  month and currency: the month's `certified_membership` in advance (decided once a month), plus every
  commission entry recorded before the month began and on no statement, plus the credit carried.
  `partnerStatementTermsOf` is the arithmetic and a CHECK holds it; a negative total is a credit,
  never a refund.
- **`past_due` is not a suspension.** A failed statement sets `certifications.billing_status`;
  `PartnersStore.certifiedOf` reads only `current` members, so the badge and new referrals stop, and
  paying by hand restores them. Nothing re-charges automatically.
- **The flag `certified_partners` is asked only when something begins**, that is, when a business
  applies or a job is opened. Withdrawing, reporting and disputing are never gated.
- **Cross-module facts come from ports, before any lock:** `SERVICE_PROVIDERS` (categories,
  country), `BUSINESS_LEADS` (a lead's category), `CategoryService.ancestors`, `FEE_ENGINE`.

## Boundary rules

- Other modules ask `CERTIFIED_BUSINESSES` (exported by this `@Global()` module) and never read these
  tables: `certifiedAmong` for the badge, `certifiedProgramsAmong` for each member's programs and badge
  labels — the business read and search's `decorateWithCertifications` (TASK-106o).
- Admin routes carry `@AdminOnly()` and name their permission:
  - `permission.services.read` / `.manage` for programs, applications and audits;
  - `permission.finance.manage` to answer a dispute.
- Every admin write is audited in its own transaction.
