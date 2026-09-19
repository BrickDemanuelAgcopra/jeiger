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

## Composition roots

`app.module.ts` (routes, the listener) and `api-worker.module.ts` (the data-rights contributor must be where
the erasure job runs). No queue.

## Boundary rules (CLAUDE.md, Backend)

- Other modules reach this one through a domain event (`service_project.updated`, `service_lead.updated`,
  `service_appointment.updated`) and never read its tables. It reads theirs through ports only.
- Product rules belong in the `config` table (PDD §21), never as constants here.
