- [ ] TASK-323 · SVC-2 · **Phase 2: credit for an invalid sponsored lead.** A business flags one inside the configured window with a reason code; Super Admin reviews; approval grants ad credit. After TASK-322.
- **Acceptance:**
  - A flag outside the window, or on an organic lead, is refused.
  - An approved flag adds a credit row equal to the click's charge and nothing is paid in cash.
  - Lint and typecheck clean locally; tests on CI; checked in a browser on the deployed site.
- **Decided while building:** the window has no default (no document states a number), the amount is the click's charge rounded down to whole minor units, and an approval and its credit are one transaction. **Not built:** a Playwright spec, and an automatic credit for a duplicate the platform could detect itself.

Part: Part K
