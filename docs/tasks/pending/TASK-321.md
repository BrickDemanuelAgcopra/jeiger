- [ ] TASK-321 · SVC-2 · **Phase 2: matching businesses and one request to several.** Suggestions by category, distance, accepting leads and response metrics; the consumer picks several, capped by `services.lead_rules`, on web and phone. PRD §12 q1516.
- **Acceptance:**
  - A request sent to three businesses creates three leads and one project.
  - The cap is the configured one and the API refuses a request above it.
  - Lint and typecheck clean locally; tests on CI; checked in a browser on the deployed site.
- **Decided while building:** a match is the mirror of Nearby Jobs (the project's category path, the same radius), suggested businesses are offered unticked, and the order is best responder, faster, nearer. The phone's send panel takes one business and is split out as TASK-321b.
- **State (2026-12-29):** code complete (437eff63), full CI 52447341777 green on 6514e296; live in v0.7.137 (deploy 52450391003, smoke 29/29). On production `GET /me/service-projects/:id/matches` answers 401 without a session (404 for an unknown route). **Left:** a signed-in walk on jeiger.com (send one request to several suggested businesses); the phone panel is TASK-321b.

Part: Part K
