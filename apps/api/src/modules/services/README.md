# `services` module

**PRD areas:** `SVC-1` (touching `INB-1`, `TAX-4`, `BIZ-5`) · **Implemented by:** P80 · TASK-080 ·
**Source of truth:** PDD §4, §8.6 · feature map §21 · ADR-088

Request a Quote: category questionnaires, projects, leads, quotes and their comparison, Nearby Jobs,
response metrics and the Guaranteed standing, appointments, and the service suggestion.

## Shape

| Piece                                                | What it owns                                                                                                                                                                                   |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `QuestionnaireService`                               | `service_questionnaires` — one per category, the most specific active one on the ancestor path answers; audited and versioned (`/admin/services/questionnaires`, `permission.services.manage`) |
| `ProjectService`                                     | `service_projects` — draft → open → hired → closed, cancelled, expired (settled on every touch); send, hire, close, cancel, broadcast, compare                                                 |
| `ServiceTargetsService`                              | who may receive a lead: the listing (`SERVICE_PROVIDERS`), the business's switch, `can('raq')` on the owner's business plan                                                                    |
| `LeadRouter`                                         | after a lead commits: its `service_lead` inbox thread (`BUSINESS_THREADS`), the `business.lead` notice, the event                                                                              |
| `LeadService`                                        | the dashboard's leads: view, quote, decline, mark won; Nearby Jobs and claims; the metrics                                                                                                     |
| `ServicesMessageListener`                            | `message.sent` → a lead's first response, once                                                                                                                                                 |
| `AppointmentService` + `AppointmentProviderRegistry` | `service_appointments`; `booking_url` and `jeiger` providers                                                                                                                                   |
| `ServiceSuggestionService`                           | `AI_ENGINE` with `services.suggest_prompt_key`, bounded; the taxonomy's names and synonyms otherwise                                                                                           |
| `ServiceSettingsService`                             | `service_settings` — accepting leads, Nearby Jobs, the appointment mode                                                                                                                        |

## Rules worth knowing before changing anything

- **The consumer's routes carry no `@Requires()`** (waived `universal`): `raq` is sold to businesses, so it is
  asked service-side of each business at the act. The dashboard carries `@Requires('raq')` on everything that
  takes on work and nothing on reading, declining, pausing or answering an appointment.
- **Every cross-module question runs before a row lock** (P60); the decision runs under it. The project row
  is locked before a lead row everywhere.
- **The project's point is rounded and never leaves for a business**; `toLead` is the one view builder for the
  business side and it has no coordinates.
- **Nothing is incremented.** `first_response_at` is set once by a conditional update and the metrics are
  recomputed by `computeResponseMetrics`.
- **Numbers are config rows**: `services.lead_rules`, `services.metrics_rules`, `services.guarantee_rules`
  (no default), `services.appointment_rules`, `services.suggest_*`, `quote.expiry_days`.

## The AI lead summary (P84b · `AI-1`, `INB-1`; ADR-097)

§24's "AI lead summary" fills `conversations.ai_summary`, the column P24 created for it and left empty.

- **A job, not the delivery path.** `LeadRouter.ensureThread` enqueues after the thread commits and never
  throws: the consumer who sent the project must not wait on a vendor to learn it went through, and a lead
  with no summary is a lead.
- **The grounding is the view the business already has** — `ProjectCore`'s fields, with the question
  _labels_ rather than their keys. No name, no account, no coordinates (PRD §12 q526), and a photo count
  rather than any media id.
- **Free prose, and it says so.** Every other output in this family is picked from tags. A summary of a
  project cannot be, and what makes it safe is that it sits beside its source, one click from the project.
  It is still asked for as JSON — "Sure! Here is a summary:" is a refusal — bounded and never truncated.
- **`BUSINESS_THREADS.setAiSummary` is a write port**: this module composes the sentence and knows nothing
  about conversations, `modules/social` stores the column and knows nothing about leads. The flag is asked
  here and deliberately not re-asked there.
- **Written once**, when the thread opens. A project edited afterwards is not re-summarised (q590).

## The public Leads API (P91 · `INT-1`; ADR-118)

`BUSINESS_LEADS` (`public-api/`) answers a business's own leads for its CRM: keyset pages by id, every status,
**marking nothing viewed** (a sync is not a person opening a lead), and less than the dashboard sees — no answers,
photos, thread or quote. The caller is always scoped to the credential's business by
`modules/monetization/public-api`. Exported beside `LeadSummaryService`.

## Composition roots

`app.module.ts` (routes, the listener), `api-worker.module.ts` (the data-rights contributor must be where
the erasure job runs) and `ServicesJobsModule`, which `api-worker` alone imports and which imports
**`ServicesModule` itself** — that is static, so Nest returns its cached instance and P64's `forRoot`
hazard does not apply. One queue, `services`, and it earns its own because its job waits on a vendor.

## Boundary rules (CLAUDE.md, Backend)

- Other modules reach this one through a domain event (`service_project.updated`, `service_lead.updated`,
  `service_appointment.updated`) and never read its tables. It reads theirs through ports only.
- Product rules belong in the `config` table (PDD §21), never as constants here.
