# Virtual goods and coins — the legal sign-off checklist

**P75 · TASK-075 · PDD §19 step 3** ("…legal sign-off on virtual goods before coins go live") ·
`RPS-8` · PDD §9.4 · PRD §2 (non-goals), §11 (assumptions), §12.1 #6 · recorded 2026-09-18.

**Status: NOT SIGNED. `virtual_goods` stays `disabled`.**

This is the checklist the sign-off is made against. It is recorded now, at the Phase 3 gate,
because step 3 turns on the two capabilities the coin economy would sit beside — Date Events
and the RPS Challenge — and the step's own sentence makes coins conditional on this page. It is
**not** legal advice and it does not answer any of its questions: every answer below is a
decision for counsel in each launch jurisdiction, and each blank is deliberately blank.

---

## What is live, and what is not

| Thing                                                 | State on staging after P75                                                                                                                                                                                                                                                                                                                                                                                               | Where it is enforced                                                                                        |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| RPS Challenge (who pays for a Date Event)             | **On** in the pilot cities, for verified daters                                                                                                                                                                                                                                                                                                                                                                          | `rps_challenge` flag, `pilot-date-events.sh`                                                                |
| Money in an RPS match                                 | **None changes hands on the result.** The loser's share of the date is set to 100%; charging it is settlement (TASK-077), which has no code                                                                                                                                                                                                                                                                              | PRD §2: "Cash-prize or wagering mechanics of any kind (RPS is engagement-only; no gambling)"                |
| Coins, a coin ledger, a coin balance                  | **Built by P102a and P102b, and unreachable**: `coin_ledger` (no transfer reason), behind the disabled flag; earning needs `virtual_goods.earn_rules`, which ships unset; P102b sells fixed coin packs for money (Stripe on the web, App Store/Play on the phone) — no pack exists or is priced until an administrator writes one, and B5's two questions are answered in code only by a **provisional default** (q1020) | `@Requires('rps.cosmetics')` → flag `virtual_goods`; ADR-146, ADR-147; PRD §12 q1014, q1017, q1019–q1021    |
| Virtual-goods catalogue (skins, arena themes, emotes) | **Built by P102a–d, and unreachable**: the `virtual_goods` table (seeded with the free defaults only; `phobos`/`tycho` off sale, unpriced), the shop on web and phone (P102c), and the administrator's catalogue with the compliance guard (P102d) — behind the disabled flag                                                                                                                                            | `virtual_goods` table, `@Requires('rps.cosmetics')`; ADR-146, ADR-148, ADR-149                              |
| `virtual_goods` flag                                  | **`disabled`**                                                                                                                                                                                                                                                                                                                                                                                                           | asserted by `infra/release/pilot-date-events.sh` **and** `pilot-region.sh` on every run — each fails if not |

The economy itself is P102's (`RPS-8`, Phase 5). Nothing in this checklist can be exercised
against the running product yet; it is written so that P102 is built against questions that
already have answers, rather than answering them in code.

---

## The checklist

Each row names the document that raises it. **Answer** and **Signed by / date** are for counsel;
a row is closed only when both are filled for **every** launch jurisdiction.

### A. Is it gambling, a lottery or a game of chance?

| #   | Question                                                                                                                                                                                                                         | Raised by                                                                    | Answer | Signed by / date |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | ------ | ---------------- |
| A1  | Does an RPS match whose **outcome decides who pays for a date** — no stake paid in, no prize paid out by the platform, the bill itself the consequence — constitute gambling, a wager or an illegal lottery in the jurisdiction? | PRD §11 ("Legal review confirms RPS … does not constitute gambling"), PRD §2 |        |                  |
| A2  | Is Rock-Paper-Scissors with **commit-reveal** (each hand sealed before either is shown, PDD §9.1) treated as a game of skill, of chance, or mixed — and does the answer change A1?                                               | PDD §9.1                                                                     |        |                  |
| A3  | Does the **50/50 fallback** (a match the platform cannot play resolves to an equal split, PDD §9.2) change A1?                                                                                                                   | PDD §9.2                                                                     |        |                  |
| A4  | Does adding virtual goods **earned by winning** RPS matches make the match a prize competition?                                                                                                                                  | `RPS-8` ("earn or buy with coins")                                           |        |                  |

### B. The goods and the coins

| #   | Question                                                                                                                                                                                                                                             | Raised by                                      | Answer | Signed by / date |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- | ------ | ---------------- |
| B1  | PDD §9.4 gives the catalogue a **`drop_rate`** and a **`rarity`**. Is any item obtainable at random for coins bought with money a **loot box** under the jurisdiction's rules, and if so, what disclosure, age limit or prohibition applies?         | PDD §9.4 (`drop_rate`, `rarity`)               |        |                  |
| B2  | The compliance guard rejects any item with **cash-out semantics** (PDD §9.4). Is "no redemption for money, goods or services, no transfer except cosmetic gifting" sufficient for coins **not** to be stored value, e-money or a payment instrument? | PDD §9.4, CLAUDE.md ("coins non-transferable") |        |                  |
| B3  | Is **cosmetic gifting** of an item (the one transfer PDD §9.4 allows) a transfer of value that B2's answer must cover?                                                                                                                               | PDD §9.4                                       |        |                  |
| B4  | What must the purchase screen disclose (price in local currency, what is and is not refundable, that coins have no cash value, expiry if any)?                                                                                                       | `RPS-8`, PAY-2                                 |        |                  |
| B5  | Refunds: is an unspent coin balance refundable, and on account deletion (`AUTH-6`, 28-day erasure) what happens to it?                                                                                                                               | `AUTH-6`, PRD §12 q397                         |        |                  |

### C. Who may buy

| #   | Question                                                                                                                                              | Raised by                                    | Answer | Signed by / date |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- | ------ | ---------------- |
| C1  | Is **18** — the working default for virtual-goods purchases and coins — the right minimum in the jurisdiction, or does local law set a different age? | PRD §12.1 #6 (default 18), PRD §12 q6 (open) |        |                  |
| C2  | Is the age gate satisfied by the account's stated birthdate, or does it need the verification an `id_verified` badge represents?                      | PRD §12.1 #6, `VER-1`                        |        |                  |

### D. Stores and payments

| #   | Question                                                                                                                                       | Raised by                           | Answer | Signed by / date |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- | ------ | ---------------- |
| D1  | Do Apple's and Google's rules for digital goods (in-app purchase for coins, randomised-item odds disclosure) permit the catalogue as designed? | CLAUDE.md (store receipts), `PAY-1` |        |                  |
| D2  | Is web purchase of coins through Stripe (`PAY-2`) permitted alongside store purchase, and what must differ between them?                       | `PAY-2`                             |        |                  |

### E. Per jurisdiction

The pilot is **Canada** (`CA`; PRD §12 q212) and its cities are **Toronto, Ottawa and Hamilton**
(`pilot-date-events.sh`, PRD §12 q451). Coins may go live in a jurisdiction only when every row
above is answered **for that jurisdiction**.

| Jurisdiction  | A answered | B answered | C answered | D answered | Counsel | Date |
| ------------- | ---------- | ---------- | ---------- | ---------- | ------- | ---- |
| Canada (`CA`) | no         | no         | no         | no         |         |      |

---

## How the flag moves, once this is signed

1. Counsel fills every row for the jurisdiction and signs the table in section E.
2. The product owner records the decision in PRD §12 (and, if any answer changes a design, in
   PDD §9.4 first — the feature map, PRD, PDD order CLAUDE.md sets).
3. P102 builds the economy **behind the still-disabled flag**, with the answers above as its
   acceptance criteria.
4. `virtual_goods` is turned on with `countries` targeting naming **only** the signed
   jurisdictions — `PUT /admin/flags/virtual_goods`, audited — and the two pilot scripts'
   `virtual_goods` assertion is changed in the same commit that records the signature.

Until then, both scripts fail a run that finds the flag on.

The Super Admin's **Monetization ▸ Virtual Goods** page (P102d, ADR-149) shows this checklist's row
ids, its status and section E from a typed copy in `apps/admin/src/lib/virtual-goods-consoles.ts`;
`virtual-goods-consoles.test.ts` reads this file and fails when they differ, so the commit that records
a signature updates that copy too. The page also says so whenever the flag is on while nothing is signed.
