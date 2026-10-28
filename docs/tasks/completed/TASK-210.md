- [x] TASK-210 · 2026-10-28 · PAY-2 · PRD §12 q1337 (new) · **Buying consumables packs is gated** — `POST /me/wallet/purchases` carries `@Requires('wallet.purchase')`, a new boolean capability behind a new flag `consumables` (off by default, held by both phase scripts); the requires-sweep waiver is gone; reading the wallet, weekly grants and spending are unchanged.

## Why

The prod operator's cross-check of the legal pages (2026-10-28): the Terms say JEIGER sells no coins, credits or stored balance (q1336), but `POST /me/wallet/purchases` charged a card through Stripe with no `@Requires`, because the requires sweep waived it as `acquisition` (`me-wallet.controller.ts:11–14`). The legal pages are published only once this is in prod with the flag off. The operator approved option A of window 4's 3i, with a new key, because `virtual_goods` gates only the RPS coin economy (`rps.cosmetics`).

## Code

- `packages/contracts/src/feature-keys.ts`: `wallet.purchase`, `{ kind: 'boolean', audience: ['consumer'] }`.
- `packages/contracts/src/flag-keys.ts`: `consumables`, gating `wallet.purchase` alone. A missing row is `FLAG_DEFAULT_RECORD`, which is off, and both `infra/release/phase4-flags.sh` and `phase5-flags.sh` list it in `HELD`, so no rollout turns it on. (The operator asked for "in no phase list"; `phase-flags.test.ts` requires every catalogued flag in exactly one list, and `HELD` is the list that keeps a flag off, as for `virtual_goods`. CI run 40633977926 failed on this.)
- `apps/api/src/modules/commerce/wallet/me-wallet.controller.ts`:
  - `@Requires('wallet.purchase')` on `purchase`;
  - the header says why;
  - the 403 description names the flag refusal.
  - `GET /me/wallet` and `GET /me/wallet/skus` have no gate.
- `apps/api/test/requires-sweep.e2e.test.ts`: the `MeWalletController` `acquisition` waiver is removed.
- `apps/api/test/modules/commerce/wallet-purchase-gate.test.ts` (new) runs through the real `RequiresGuard` and `EntitlementResolver`, with flags answered from the catalogue's `flagsGating`:
  - `flagsGating('wallet.purchase')` is exactly `['consumables']`, and the default record evaluates off;
  - both phase scripts hold it in `HELD` and name it nowhere else;
  - only `purchase` is gated;
  - flag off → 403 `flag`, and the purchase service is never called;
  - flag on with no plan cell → 403 `plan`;
  - flag on and granted → 201, once, with the namespaced idempotency key;
  - both GETs → 200 with the flag off.
- `packages/contracts/test/feature-keys.test.ts` (70 keys) and `flag-keys.test.ts` (`TASK210_FLAG_KEYS`).
- `apps/web/e2e/wallet-and-organizer.spec.ts`: the Buy test turns `consumables` on and grants `wallet.purchase` to its account, then restores the flag's state and revokes the cell.

## Docs

The feature map §28 Consumables row, PDD "Ledger ▸ As built for consumables", and PRD §12 q1337.

## Not changed (out of scope, reported to the prod operator)

- `/me/store`, which records a pack the App Store or Play already sold, is still waived as `acquisition`.
- The web and phone wallet screens still show Buy. With the flag off, Buy answers 403 `flag`. `consumable_skus` ships empty; I have not checked whether prod has packs on sale.

## Verification

- Acceptance is the PR's CI run: tests run on the CI machines, not the owner's PC (owner, 2026-10-25).
- Locally only `pnpm lint`, `pnpm typecheck` and `pnpm format:check`.

Part: Part H
