# ADR-158 — The calls console and the calls figures

- **Status:** Accepted
- **Date:** 2026-10-03
- **Task:** TASK-104c (§40 Social ▸ Calls and the `calls.*` analytics facts)
- **Refs:** PRD `SOC-3`, `ANA-1` · feature map §19 (Super Admin column "RTC provider, eligibility, geo
  flags, analytics"), §34, §40 Social · ADR-155 §4, ADR-156, ADR-157 · PRD §12 q713 (calls item),
  q1059, q1067, q1069, q1071 (new)

## Context

TASK-104a shipped three read-only admin routes: `/admin/calls/rules` and `/admin/calls/stats`
(`permission.config.read`, nobody on any row), and `/admin/calls/:callId` (`permission.case.read`,
one call for a `call` case). §40's Social ▸ Calls node pointed at TASK-104. §34 had no calls figure,
because nothing produced one (q713).

## Decision

### 1. A console of rules, readiness and outcomes — never a list of calls

`/social/calls` draws the following:

- **The provider's readiness.** `providerStatus` names the first missing piece, in the order an
  operator fixes them: `calls.rtc_provider`, then the Jitsi domain, then the app id and
  `JITSI_APP_SECRET`. When ready, it names the origin the consumer web must carry
  (`CALLS_JITSI_ORIGIN`, q1069), because no API can read that value.
- **The resolved rules.**
- **Outcomes and quality** over 7, 30 or 90 days.
- **The `calls` flag, open `call` cases and the six `calls.*` rows**, through the shared
  `SocialConsole`.

No read in `lib/server/calls.ts` lists calls, and a unit test greps the three paths it does read.

### 2. One call by id, from its case

`/social/calls/[callId]` shows one call's facts and each party's quality report. It is reached two
ways:

- the case page's Subject link, for `entityType === 'call'`;
- the GET form on the console, which redirects on a valid id.

It asks what a case asks, so a Trust & Safety moderator without `permission.config.read` reaches it
from the case, while the console's rule panels say in place which permission they need.

### 3. Four platform facts on the existing `social` source

`calls.placed` (by media and the caller's country), `calls.answered` (by media), `calls.ended` (by
end reason) and `calls.minutes`. Each is counted on the day of its own instant (`created_at`,
`answered_at`, `ended_at`), so a call across midnight is never counted twice for one act. The facts
have no subject: a call belongs to two people and §40's rule is outcomes, never who. They join the
`social` source, so no source value and no CHECK migration are needed. They sit on the platform
dashboard with the end-reason and country breakdowns.

Quality is **not** a daily fact. Percentiles do not sum across days, and the window in
`/admin/calls/stats` already answers them (q1071).

## Consequences

- q713's calls item is answered.
- Calls' daily trend is on Analytics ▸ Platform. Their window of outcomes and quality is on
  Social ▸ Calls.
- The console still cannot check the web's `CALLS_JITSI_ORIGIN` (q1069); it states the value it must
  be.

## References

`apps/admin/src/{lib/call-console.ts, lib/server/calls.ts, lib/social-consoles.ts,
app/(admin)/social/calls/page.tsx, app/(admin)/social/calls/[callId]/page.tsx,
app/(admin)/trust-safety/moderation-queue/[caseId]/page.tsx}`;
`apps/api/src/modules/social/analytics/social-analytics.source.ts`;
`packages/contracts/src/analytics.ts`; tests `apps/admin/test/unit/call-console.test.ts`,
`apps/admin/e2e/calls.spec.ts`, `apps/api/test/modules/analytics/sources.test.ts`,
`apps/api/test/integration/analytics.integration.test.ts`.
