- [x] TASK-313 · 2026-12-28 · PAY-3 · files: `payment-intent.handler.ts`, `payment-intent-handler.test.ts`, `gifts.integration.test.ts` (api); `docs/JEIGER_PRD.md` (`ADS-4`, `ADS-5`, `SVC-2`, `PAGE-2`, `PLAN-4`, `RST-8`, `INB-2`, `PAY-4`, `MON-6`, §12 q1513–q1520), `docs/JEIGER_PDD.md` §8.17, `docs/jeiger-feature-map.md`, `Pending_Tasks.md` Part K, `docs/tasks/pending/TASK-314.md`–`TASK-340.md`; `package.json` (node-forge 1.5.0) (155a1ab8, f20e3f3a) · verification: full dispatched CI run 52412522467 green on abfeca38 (unit, integration with the rewritten gift case, Playwright, audit); the push run 52408810486 on 155a1ab8 was green except the audit, which failed on two node-forge advisories that f20e3f3a clears. Released v0.7.132 (deploy 52415898076, smoke 29/29). **Not walked on production:** a declined card followed by a second card on a real gift checkout (production is on Stripe sandbox keys, q1300).

Opened as: TASK-313 · PAY-3 · **Phase 0: the documents for Part K, and q489.** Feature map, PRD (`ADS-4`, `ADS-5`, `SVC-2`, `PAGE-2`, `PLAN-4`, `RST-8`, `INB-2`, `PAY-4`, `MON-6`, §12 q1513–q1520), PDD §8.17, the task files TASK-314–TASK-340, and the gift checkout fix of q489.

- **Acceptance:**
  - A gift whose card is declined stays payable; `payment_intent.succeeded` activates it and `payment_intent.canceled` closes it.
  - Every later task in Part K has a file, a requirement ID and a decision to cite.
  - Lint and typecheck clean locally; tests on CI; checked in a browser on the deployed site.
