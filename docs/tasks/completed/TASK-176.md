- [x] TASK-176 · 2026-10-24 · EVT-17 · PRD §12 q1285 (new) · **Digital greeting cards** — Create ▸ Card from the Invitation Style pieces and a message; an unguessable, view-only link with no open receipts; flag `greeting_cards` off; moderation before share (owner directive, 2026-10-24).

## Docs (first)

- `docs/JEIGER_PRD.md` §12 **q1285**: a card is the Invitation Style pieces (artwork or none, a colour or a custom hue with the text colour computed, a font, an effect) plus a message and optional names — no uploaded poster yet; drafts private; **share** runs the policy scan and refuses a prohibited term, an edit of a shared card is scanned again; the link `/c?t=` (32 random bytes, SHA-256 stored) is view-only, `noindex`, no referrer, no preview, **no receipt**; withdraw ends it; limits as config.
- `docs/JEIGER_PDD.md` §8.13: the table as built, the routes, the gates. `docs/jeiger-feature-map.md` row marked built; `Pending_Tasks.md` (TASK-176 removed).

## Code

- **Contracts** `greeting-cards.ts` (statuses, strict write — a preset **or** a hue —, public/owner/list/share shapes); flag `greeting_cards` (off, gates `greeting_card.create`); config `greeting_card.message_max_length` 600, `greeting_card.max_per_user` 100.
- **API** (content module, `greeting-cards/`): migration `1789012560000` (additive; every catalogue a `${list(X)}` CHECK, colour exactly one, a hash exactly when shared, unique, hue 0–359); `GreetingCardService` (owner-only drafts, the limit, `POLICY_SCAN` on share and on editing a shared card, the token minted once and only hashed, `viewShared` reads by hash and records nothing, withdraw); `GreetingCardsController` (`@Requires('greeting_card.create')` on create, edit and share; **delete and withdraw are never gated** — the requires sweep's `self-service` waiver; the shared read `@Public()`, `no-store`, `no-referrer`, token in the `t` query the logger already redacts); `GreetingCardDataRightsContributor` (export; erasure deletes the cards and so their links); the entity in `entity-registry.ts`.
- **Web**: `/cards` (your cards, the composer when open), `/cards/:id` (edit, share — the link shown once and copied —, end the link, delete), `/c?t=` (public, read with **no session**, `noindex`, `no-referrer`, no Open Graph); `GreetingCardForm` (real radio groups for artwork, colour, font, effect; the custom hue; live preview through `InvitationStyleFrame` with the computed text colour), `GreetingCardView`, `GreetingCardShare`; the account menu's "Greeting cards" entry while the flag is on. Messages en/es.

## Verification

- **Acceptance is the PR's CI run** (tests run on the CI machines, not the owner's PC — owner, 2026-10-25); its run id is in the PR and the operator's verdict, not in this file. Locally after rebuilding on TASK-175 `0c5dda0b` (TASK-174 `40e4a6b6`, TASK-173 `2c0be9da`, TASK-172 `84230c93`, TASK-171 `605a2ca7`, main `84626a51`): `pnpm lint`, `pnpm typecheck`, `pnpm format:check` only. The rebuilt diff's added and removed lines are byte-identical to the old stack's, apart from the earlier tasks' own rebuilds.

### Earlier local runs (2026-10-24, before the CI-only rule; on the old TASK-170 base)

- Contracts: flag and key lists (+1 each). API: sweeps (`requires-sweep` with the two `self-service` waivers, `route-shadowing`, `check-catalogues` +`GREETING_CARD_STATUSES`, OpenAPI digest +7 routes, create documented 201).
- Integration `greeting-cards.integration.test.ts` **7/7** on PostgreSQL: owner-only drafts and the limit; share refused on a prohibited term with nothing minted, a clean share stores only the token's SHA-256; anybody with the link sees the card with nothing of the owner's identity, withdraw ends it, a re-share mints a new link; an edit of a shared card is screened again; the CHECKs; erasure removes the cards and their links; with no scanner wired, nothing is shared (fails closed). **Mutation-checked:** share without the screen → red.
- Web: `greeting-card-actions.test.ts` 4 (the write — hue without palette, no artwork as null —, edit and the refusal's field, share and CSRF first, the shared read with no session), the header's flag-gated entry.
- Playwright `greeting-cards.spec.ts` **Chromium + WebKit 1/1**: make a card (artwork, colour, font, effect, names) → its page as a draft → share → a visitor with no account sees it, with `noindex`, `no-referrer` and no `og:` tags → an edit with a prohibited term is refused and the link still shows what was shared → end the link → the visitor's page says the card is not available; axe clean on the composer and the shared page. **Mutation-checked:** the edit re-screen removed → red.
- Full API unit suite: 729 files — the composition-root sweep caught `POLICY_SCAN` missing from the **indexer** (it composes the content module without the trust module); the scanner is now optional as in `ReviewService`, and sharing refuses without one. The flags-routes access tests failed under the parallel sweep and pass alone (the recorded load flake). Web 1,748 · contracts 3,733 · mobile 746; lint + typecheck clean.
- Found while running it: the card entity was missing from `entity-registry.ts` (the integration test supplies its own entities, so it could not see it) — added; and a spec that typed before hydration appended to the old message instead of replacing it — the spec now waits with `hydrated()`.
- Screenshots `docs/evidence/task-176/`: 1 the composer with its preview · 2 the shared card · 3 the share controls · 4 an ended link.

## Follow-ups

- An uploaded poster on a card (a new media owner type and its own moderation path).
- The phone has no cards screen.
