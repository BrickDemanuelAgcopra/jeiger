- [ ] TASK-313 · PAY-3 · **Phase 0: the documents for Part K, and q489.** Feature map, PRD (`ADS-4`, `ADS-5`, `SVC-2`, `PAGE-2`, `PLAN-4`, `RST-8`, `INB-2`, `PAY-4`, `MON-6`, §12 q1513–q1520), PDD §8.17, the task files TASK-314–TASK-340, and the gift checkout fix of q489.
- **Acceptance:**
  - A gift whose card is declined stays payable; `payment_intent.succeeded` activates it and `payment_intent.canceled` closes it.
  - Every later task in Part K has a file, a requirement ID and a decision to cite.
  - Lint and typecheck clean locally; tests on CI; checked in a browser on the deployed site.

Part: Part K
