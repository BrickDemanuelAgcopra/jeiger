- [ ] TASK-323 · SVC-2 · **Phase 2: credit for an invalid sponsored lead.** A business flags one inside the configured window with a reason code; Super Admin reviews; approval grants ad credit. After TASK-322.
- **Acceptance:**
  - A flag outside the window, or on an organic lead, is refused.
  - An approved flag adds a credit row equal to the click's charge and nothing is paid in cash.
  - Lint and typecheck clean locally; tests on CI; checked in a browser on the deployed site.
- **Decided while building:** the window has no default (no document states a number), the amount is the click's charge rounded down to whole minor units, and an approval and its credit are one transaction. **Not built:** a Playwright spec, and an automatic credit for a duplicate the platform could detect itself.
- **State (2026-12-29):** code complete (a5fe4bfd, test fix c34340a9), full CI 52447341777 green on 6514e296; live in v0.7.137 (deploy 52450391003, smoke 29/29). Migration `1789019200000` applied. On production the sponsorship read and the admin queue answer 401 without a session. `services.lead_credit_rules` is unset, so no business can ask yet. **Left:** set the window, then walk a request and its approval on the two consoles.

Part: Part K
