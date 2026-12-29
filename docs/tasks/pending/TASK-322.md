- [ ] TASK-322 · SVC-2 · ADS-4 · **Phase 2: a sponsored place in the quote flow.** Placement `quote_flow`; a request delivered to a sponsored business writes a billable click in the same transaction as the lead. After TASK-321 and TASK-318.
- **Acceptance:**
  - A sponsored business is labelled in the suggestions.
  - No lead, no charge; one lead, one click, however often the request is retried.
  - Lint and typecheck clean locally; tests on CI; checked in a browser on the deployed site.
- **Decided while building:** the offer is remembered on the server, so the send takes nothing about sponsorship from the client; the click is recorded after the leads commit (the budget counters are Redis), and never fails a send.

Part: Part K
