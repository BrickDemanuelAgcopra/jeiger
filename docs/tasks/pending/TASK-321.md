- [ ] TASK-321 · SVC-2 · **Phase 2: matching businesses and one request to several.** Suggestions by category, distance, accepting leads and response metrics; the consumer picks several, capped by `services.lead_rules`, on web and phone. PRD §12 q1516.
- **Acceptance:**
  - A request sent to three businesses creates three leads and one project.
  - The cap is the configured one and the API refuses a request above it.
  - Lint and typecheck clean locally; tests on CI; checked in a browser on the deployed site.

Part: Part K
