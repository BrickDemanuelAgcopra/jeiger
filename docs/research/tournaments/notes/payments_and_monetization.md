# Payments, payouts, monetization and subscription gating for organizer-run tournament registrations

Research date: 2026-11-25. Scope: JEIGER (NestJS + Postgres, Stripe already integrated, US + Philippines). Every fact carries a URL; items needing legal or provider confirmation are flagged **[CONFIRM]**. This file also checks the owner's draft (`00_user_initial_draft.md`), mainly its "Payments" paragraph (the "§10" in the brief; the draft has no numbered sections).

## Q1. Stripe Connect: charge types, merchant of record, fees, refunds, disputes, account types, PH support, holds, webhooks

### Takeaway

For a US platform whose organizers run the events, the realistic options are **destination charges with `on_behalf_of`** (the organizer is the business of record and the platform keeps a fee) or **direct charges** (the organizer is the merchant). Separate charges and transfers only make sense when one payment is split across several organizers or venues. **Stripe cannot onboard Philippine organizers as connected accounts.** The Philippines is not a Stripe merchant country, and Connect cross-border payouts only serve US/UK/EEA/CA/CH. The only Stripe route to PH organizers is Global Payouts, which pays by wire and does not make the organizer a merchant. Philippine organizer collections therefore need a local provider (PayMongo or Xendit).

### Cited Findings

**Charge types and who carries the risk**

- **Direct charges.** The charge is created on the connected account. "Funds always settle in the country of the connected account." "Refunds and chargebacks reduce the connected account's balance." The platform can choose whether Stripe fees are debited from the connected account or from the platform. The platform's application fee goes to the platform balance. Direct charges require the `card_payments` capability and "aren't recommended for legacy v1 Express and Custom accounts — switch to v2 accounts, or use destination charges" — [Stripe: Charge types](https://docs.stripe.com/connect/charges)
- **Destination charges.** The charge is created on the platform and some or all of the funds transfer to the connected account at once. "Refunds and chargebacks reduce your platform's balance." "Stripe debits fees from your platform's balance." Stripe positions these for marketplaces where "customers transact with your platform for products or services provided by your connected accounts" — [Stripe: Charge types](https://docs.stripe.com/connect/charges)
- **Separate charges and transfers (SCT).** The charge is decoupled from the transfers. Use it for one payment going to many recipients, a charge made before the recipient is known, or a transfer larger than the charge. "Your account balance is debited for the cost of the Stripe fees, refunds, and chargebacks." Stripe advises: "Use them only if your business use case requires them" — [Stripe: Charge types](https://docs.stripe.com/connect/charges)
- **`on_behalf_of`** makes "the connected account the business of record for the payment." With it, the charge settles in the connected account's country, uses that country's fee structure and the connected account's statement descriptor, and puts the connected account's address on the statement when its country differs from the platform's — [Stripe: Charge types](https://docs.stripe.com/connect/charges)
- **Disputes.** On direct charges, the disputed amount is debited from the connected account, and the dispute fee goes to the platform or the account depending on configuration. On destination charges and SCT, "with or without `on_behalf_of`, your platform balance is automatically debited for the disputed amount and fee". The platform can try to recover the money by reversing the transfer. "If you're using Express or Custom legacy account types, your platform is responsible for disputes and fraud." — [Stripe: Charge types](https://docs.stripe.com/connect/charges)
- **Pending refunds.** If the debited balance is short, the refund stays `pending` and fails with `insufficient_funds` after 45 days. For destination charges, "If the refund request also attempts a transfer reversal, but the connected account has an insufficient balance, the refund request returns an error" — [Stripe: Charge types](https://docs.stripe.com/connect/charges)
- **Refund parameters.**
  - `refund_application_fee`: on a full refund, the whole application fee is refunded; on a partial refund, the fee is refunded "in an amount proportional to the amount of the charge refunded."
  - `reverse_transfer`: the transfer is reversed "proportionally to the amount being refunded."
  - Both can only be done "by the application that created the charge."
    — [Stripe API: Create a refund](https://docs.stripe.com/api/refunds/create)
- **Fees.** Destination charges and SCT "typically use the platform's pricing plan." With `on_behalf_of`, the connected account's country sets the country-specific fees billed to the platform — [Stripe: Charge types](https://docs.stripe.com/connect/charges)

**Account model ("controller properties" / Accounts v2)**

- Accounts v2 uses _configurations_:
  - `merchant` accepts payments (`card_payments`, `stripe_balance.payouts`).
  - `recipient` receives transfers (`stripe_balance.stripe_transfers`, which is "required to use indirect charges").
  - `customer` lets the platform bill the account itself, for example the organizer's subscription, with no separate Customer object.
    — [Stripe: Accounts v2](https://docs.stripe.com/connect/accounts-v2)
- Responsibility is set per account with `defaults.responsibilities.fees_collector` and `losses_collector`, each `stripe` or the platform. Dashboard access is set with `dashboard: "full"` and similar values. This replaces the old Standard/Express/Custom labels. Stripe "discourages indefinitely maintaining both Accounts API versions simultaneously" — [Stripe: Accounts v2](https://docs.stripe.com/connect/accounts-v2)
- Accounts v1 is still required for OAuth-connected accounts and for recipient-service-agreement accounts — [Stripe: Accounts v2](https://docs.stripe.com/connect/accounts-v2)

**Philippines support**

- Stripe's global availability page lists these Asia-Pacific countries: Australia, Hong Kong, India (preview), Indonesia (preview), Japan, Malaysia, New Zealand, Singapore, Thailand. **The Philippines is not listed** — [Stripe Global](https://stripe.com/global)
- Connect cross-border payouts: "Platforms based in the US, UK, EEA, Canada, or Switzerland can transfer funds to connected accounts in any of those regions … Stripe doesn't support self-serve cross-border payouts to countries outside the listed regions. Contact sales … or use Global Payouts." Cross-border payouts work only with destination charges or SCT **without** `on_behalf_of`, and not with recipient-service-agreement accounts — [Stripe: Cross-border payouts](https://docs.stripe.com/connect/cross-border-payouts)
- Global Payouts from a US sender **does** list the Philippines as a recipient, for both companies and individuals. Payouts go by wire in PHP, or in USD (private preview), and need only email and name — [Stripe: Global Payouts recipient requirements](https://docs.stripe.com/global-payouts/recipient-requirements)
- Third-party sources conflict. Wise says Stripe doesn't support PH-incorporated businesses. A HitPay doc lists PH as a "Stripe Standard Connect market" for its partners. Neither is a Stripe primary source — [search summary incl. Wise/HitPay](https://docs.hitpayapp.com/files/availability-by-market) **[CONFIRM with Stripe sales]**

**Authorization windows**

- Card-not-present, customer-initiated holds last 7 days on Visa, Mastercard, Amex and Discover. Merchant-initiated Visa holds last 5 days (exactly 4 days 18 hours). Card-present holds last 2 days on Mastercard, Amex and Discover and 5 days on Visa. When a hold expires, the funds are released and the PaymentIntent becomes `canceled` — [Stripe: Place a hold](https://docs.stripe.com/payments/place-a-hold-on-a-payment-method)
- Extended authorization runs up to 30 days but has limits:
  - It needs IC+ pricing; blended-pricing accounts must contact support.
  - Visa allows it in all categories with a 0.08% surcharge outside lodging and rental, customer-initiated only. Mastercard allows it in all categories. Amex allows only lodging and vehicle rental. Discover allows travel and lodging only, and since September 2023 excludes "recreational services" and "amusement parks."
  - Stripe notes that "for many networks extended validity windows are only for cases where you don't know the final amount" — which does not fit a fixed entry fee.
    — [Stripe: Extended authorization](https://docs.stripe.com/payments/extended-authorization.md?platform=web&ui=elements)
- `automatic_delayed` capture (`capture_by` = `auth_expiry`, `end_of_day` or `target_delay`, up to 30 days) is in **private preview** — [Stripe: Place a hold](https://docs.stripe.com/payments/place-a-hold-on-a-payment-method)

**Webhooks**

- "Stripe doesn't guarantee the delivery of events in the order that they're generated … Don't use `created` to determine event order … Track event IDs to identify duplicate deliveries." Sometimes two separate Event objects are sent for one change; deduplicate them on `data.object.id` + `event.type`. Return 2xx quickly and process through an async queue. Live retries continue for up to 3 days. Verify the `v1` HMAC signature against the raw body with a 5-minute tolerance. Connect needs separate destinations for "Your account" events (destination charges, SCT) and "Connected accounts" events (direct charges, payouts, onboarding) — [Stripe: Webhooks](https://docs.stripe.com/webhooks)

### Inferences

- Recommended US setup:
  - **Organizer is the seller:** destination charges with `on_behalf_of` plus `application_fee_amount`, on v2 accounts with `merchant` + `recipient` configurations. Disputes still debit JEIGER's balance first, so JEIGER needs a reserve policy and transfer reversal.
  - **Organizer should carry losses directly:** direct charges on v2 accounts with `losses_collector` set to `stripe`. This is the cleanest seller-of-record match, but JEIGER would have to keep payment-method configurations on each connected account.
- The draft's "match seller-of-record" principle is correct. JEIGER should pick per region and record the merchant of record on every order. That record is what the receipt (`ConsentVersion`/receipt naming in the draft) has to show.
- **Do not authorize and hold for future events.** A 7-day customer-initiated window (5 days merchant-initiated on Visa) cannot cover a tournament weeks away, and extended authorization is a poor fit (IC+ only, network restrictions, fixed amounts). The draft is right. Concretely: capture at registration and refund under policy. For waitlists, save the payment method with a SetupIntent and charge it off-session only after the person consents to the offer.
- Idempotency: use a Stripe `Idempotency-Key` on every create or refund call, a unique `stripe_event_id` table, and an outbox. This fits JEIGER's existing BullMQ `idempotencyKey` pattern (CLAUDE.md).

### Gaps

- No primary Stripe statement was found that rules a PH connected account in or out under a custom (sales-negotiated) arrangement **[CONFIRM with Stripe]**.
- Default payout schedules and reserve mechanics for connected accounts were not fetched. Stripe docs on `delay_days` and Connect risk reserves should be checked.
- A precise current mapping of legacy Standard/Express/Custom to v2 controller combinations was not retrieved verbatim.

## Q2. PayMongo and Xendit (Philippines): sub-merchants, splits, GCash/Maya/QR Ph, refunds, payouts, approval

### Takeaway

Both providers support a parent/child (platform/sub-account) model in the Philippines, but each has gates and gaps.

- **PayMongo:** child accounts through "Onboarding-as-a-Service" or linked accounts, _by request only_, for registered businesses. Per-method refund windows are published.
- **Xendit:** split rules through xenPlatform are on by default for PH accounts. Splits happen after settlement, net of fees, and are **not** reversed on refund.

Neither provider's docs, as fetched, state who carries chargebacks. That has to come from the contract.

### Cited Findings

**PayMongo**

- Onboarding-as-a-Service lets platforms "create and operate PayMongo accounts for its own users." The lifecycle is create child, verify the authorized representative, activate. Activated children can add "Wallets-aaS, QR Ph-aaS, and Payment Acceptance" without onboarding again — [PayMongo: Onboarding-as-a-Service](https://docs.paymongo.com/docs/onboarding-as-a-service.md)
- Access is "available by request to registered businesses" (Sole Proprietor, Partnership, OPC, Corporation) that PayMongo approves for linked accounts. Individual accounts must upgrade first. "Partner KYC reliance" is a separate opt-in request. Liability sits in the Terms of Use, "Part IV — Platform Capability / Account Linking Feature" — [PayMongo: Onboarding-as-a-Service](https://docs.paymongo.com/docs/onboarding-as-a-service.md)
- A payment-splitting feature exists: platform accounts split payments to multiple connected child accounts using fixed or percentage amounts, with the remainder going to the parent. Linked accounts need PayMongo approval, and fully managed child accounts are a separate request. These pages now 404 at their old URLs, so this comes from search snippets only — [PayMongo: Payment splitting (search index)](https://developers.paymongo.com/docs/payment-splitting); [PayMongo docs index](https://docs.paymongo.com/llms.txt)
- PayMongo refund windows by method:

  | Method             | Refund window  | Time to reflect / notes          |
  | ------------------ | -------------- | -------------------------------- |
  | Cards              | 60 days        | Up to 30 days                    |
  | GCash              | 180 days       | 24 h                             |
  | GrabPay            | 90 days        | 24 h                             |
  | Maya               | 12 months      | Full refund only on the same day |
  | BPI online         | 30 days        | —                                |
  | QR Ph              | 30 days        | Real-time under PHP 50,000       |
  | UBP online banking | Not refundable | —                                |

  Only `paid` payments can be refunded. A refund on an already-paid-out transaction is "deducted from your next payout" — [PayMongo: Refunds](https://docs.paymongo.com/docs/payment-acceptance-refunds.md)

- PayMongo documents payouts, a payout-schedule API, and "Instant Settlement" ("Get paid the moment a transaction is completed — no clearing periods") — [PayMongo docs index](https://docs.paymongo.com/llms.txt)

**Xendit**

- xenPlatform has a Master Account that creates sub-accounts, each with its own balance and transaction history. Funds can be paid out to sub-account bank accounts — [Xendit: xenPlatform](https://docs.xendit.co/xenplatform)
- Split rules can be flat or percentage, with multiple routes; each route produces its own split payment and webhook. Splits are same-currency only (IDR, PHP, THB, VND, MYR). The split is computed on "total transaction amount minus transaction fees." "A 100% split rule will fail." "Upon issuing refunds, your split fees will _not_ be returned to the source account automatically." A payment can succeed while its split fails, in which case you reconcile with a manual Transfer — [Xendit: Split payments](https://docs.xendit.co/docs/split-payments)
- Split rules are "automatically enabled for Indonesia and Philippines." Xendit fees come out of the sub-account at settlement by default, while xenPlatform fees are billed to the platform. Routing uses the `for-user-id` and `with-split-rule` headers — [Xendit help: fees to sub-account](https://help.xendit.co/hc/en-us/articles/4407834246169-Can-I-make-all-fees-Xendit-fee-and-Xenplatform-fee-billed-to-sub-account); [Xendit API: create split rule](https://docs.xendit.co/apidocs/create-split-rule.md)
- PH pricing per search snippet: GCash 2.3%, Maya 1.8%. Not verified on the live page — [Xendit PH pricing](https://www.xendit.co/en-ph/pricing/) **[CONFIRM]**

### Inferences

- **PH design:** each PH organizer is a PayMongo child account (or a Xendit sub-account). The platform fee is taken by split or transfer, and the organizer is the merchant.
  - Because Xendit does not reverse splits on refund, JEIGER's ledger must post an explicit "recover platform fee" transfer, or decide by policy that the platform keeps its fee on refunds.
  - PayMongo's per-method refund windows (QR Ph 30 days, cards 60 days) mean late cancellations can exceed the window. Those need a fallback: credit or manual bank refund.
- The organizer needs a registered-business prerequisite (PayMongo), which affects who can be a paid-event organizer in PH. Expose it as an admin-configurable eligibility rule, not hard-coded.

### Gaps

- Chargeback and dispute liability between parent and child was not found for either provider **[CONFIRM with provider contracts]**.
- PayMongo MDR and fee schedule, approval SLA, and child payout timing were not retrieved.
- It was not confirmed whether GCash, Maya and QR Ph can be used on split or child-account payments specifically.

## Q3. How competitors monetize; fee absorb vs pass-through; taxes; prizes and side bets

### Takeaway

The dominant model is a per-registration **player service fee** passed through to players, plus small organizer setup and add-on fees. Subscription tiers are mainly for clubs and venue software. Absorb-vs-pass-through is a standard toggle. Tax treatment of entry fees varies by US state, and PH has a 12% VAT on digital services with marketplace withholding rules. Cash prizes and side bets are a legal risk area, especially in the Philippines.

### Cited Findings

**Competitor pricing**

- **PickleballTournaments.com** (formerly PickleballBrackets):
  - $25 one-time setup per tournament.
  - Amateur player service fee of "$5 + 7.99% of the total registration fee per player," "paid by players." The organizer is billed only for comp or cash registrations.
  - Pro fee of $25 per event where brackets carry $10,000+ in prize money.
  - Escrow at +$5 per registration for organizers without Stripe; SMS at +$0.35 per registration.
    — [PickleballTournaments pricing](https://pickleballtournaments.com/pricing)
- Its help docs say the new fee applies to tournaments opening on or after 2026-08-03. The legacy fee was $5 per event capped at $10 per player, and service fees are non-refundable. Stripe processing of 2.9% + $0.30 is paid by the organizer — [pickleball.com docs: Tournament pricing](https://pickleball.com/docs/en/72000615191-tournament-pricing.html). Secondary pages conflict on escrow ($2 vs $5) and SMS ($0.25 vs $0.35) **[source conflict]**.
- **Eventbrite (US):** free events cost nothing ("Publish unlimited free events at no cost"). Paid tickets carry a 3.7% + $1.79 service fee per ticket plus 2.9% payment processing per order. "Buyers cover ticket fees by default"; the organizer can absorb them per ticket type. Pro starts at $15/month (email marketing) — [Eventbrite organizer pricing](https://www.eventbrite.com/organizer/pricing/)
- **CourtReserve:** a club SaaS on monthly tiers (pricing page: Launch $199, Advance $369, Momentum $549; an older update page lists different figures), "free for your players." An "Enable Convenience Fee" setting exists in Integrated Payments, but the amount was not found — [CourtReserve pricing](https://courtreserve.com/pricing); [CourtReserve pricing update](https://courtreserve.com/pricing-update/) **[source conflict on tier prices]**
- Playtime Scheduler and PlayByPoint pricing were not retrieved (see Gaps).

**Taxes**

- **US sales tax on entry fees** varies by state:
  - Minnesota treats participant entry fees as generally taxable when they pay for use of an athletic facility, but exempts a marathon on city streets with no spectator charge — [MN Revenue: Admissions and entry fees](https://www.revenue.state.mn.us/guide/admissions-and-entry-fees)
  - Idaho taxes amateur-classification entry fees but not professional ones — [Idaho: Tournaments and events](https://tax.idaho.gov/?p=3474)
  - Kansas (1990 notice) taxed league and tournament fees — [KS notice 90-08](https://ksrevenue.gov/taxnotices/notice90-0831.pdf)
  - New York (2017) taxes admission to athletic events even for exempt organizers — [NY TSB-A-17(8)S](https://tax.ny.gov/pdf/advisory_opinions/sales/a17_8s.pdf)
- **PH VAT:** RA 12023 imposes 12% VAT on digital services consumed in the PH. Nonresident digital service providers must register. E-marketplaces must withhold VAT for nonresident sellers. RMC 47-2025 says an e-marketplace is not liable when payment goes directly to the nonresident provider. 2026 BIR guidance (KPMG, June 2026) says an e-marketplace may still be treated as a DSP if it collects the VAT in advance — [PwC PH: RMC 47-2025](https://www.pwc.com/ph/en/tax/tax-publications/tax-alerts/2025/tax-alert-12.html); [KPMG: PH VAT digital services 2026](https://kpmg.com/us/en/taxnewsflash/news/2026/06/philippines-vat-digital-services.html); [Forvis Mazars: RR 3-2025](https://www.forvismazars.com/ph/en/insights/tax-alerts/bir-rr-03-2025)

**Prizes and side bets (PH)**

- Under the Revised Penal Code, gambling covers games of chance with wagers. Executive Order 13 widened "illegal gambling" to games that depend on "skill or chance or both" when wagers are at stake and no agency authorizes them. PAGCOR may regulate skill games when other gambling elements are present. Fantasy sports betting is illegal unless PAGCOR licenses it — [Chambers Gaming Law 2025: Philippines](https://practiceguides.chambers.com/practice-guides/gaming-law-2025/philippines); [lawyer-philippines.com](https://www.lawyer-philippines.com/articles/legality-of-online-games-in-the-philippines)
- For esports, the GAB treats a prize pool above ₱10,000 as professional, needing a GAB permit (₱800/day). The source may be dated — [unbox.ph](https://unbox.ph/news/all-major-e-sports-events-will-have-to-abide-by-new-government-guidelines/) **[CONFIRM current GAB rules]**

### Inferences

- Model JEIGER's fees on PickleballTournaments and Eventbrite:
  - a platform fee per registration (fixed + %), configurable per region, plan and partner;
  - an organizer toggle for pass-through vs absorb;
  - a separate processing-fee line;
  - an explicit "platform fee non-refundable" policy flag. That flag must be configurable, since many consumer-protection norms expect a full refund when the organizer cancels **[CONFIRM legal]**.
- This maps directly onto JEIGER's existing `fee_schedule` rule (partner > plan > region > global, effective-dated, integer minor units; CLAUDE.md "Money").
- **Side bets between players:** do not build them. Under EO 13, a skill contest with wagers is illegal gambling unless licensed. Organizer-funded prizes (sponsored, not player-staked) are the lower-risk pattern. Prize pools funded from entry fees need a legal opinion in both the US (state law) and the PH **[CONFIRM legal]**. JEIGER's RPS "loser pays the date" feature already sits close to this line and deserves the same review.
- Sales tax: JEIGER should store a taxability flag and a facility/admission split per tournament and region. Stripe Tax with Connect could compute it [Stripe: Tax with Connect](https://docs.stripe.com/tax/connect.md), but the seller of record decides who owes it.

### Gaps

- Playtime / Playtime Scheduler, PlayByPoint, Tournament Software and USTA TennisLink fee structures were not retrieved.
- No US marketplace-facilitator analysis for event entry fees.
- No primary BIR text on official receipt / e-invoice obligations for organizer entry fees (RR 3-2025 and EIS were not read in full).
- No current PAGCOR guidance on amateur sports cash prizes.

## Q4. Refunds and cancellations, credits, waitlist auto-charge, split team payments, deposits

### Takeaway

Provider mechanics (refund windows, fee reversal, auth expiry) set hard limits on refund and deposit design. Policy patterns (credit vs refund, waitlist consent) were not well documented by competitors in the sources fetched.

### Cited Findings

- On Stripe, partial refunds are allowed repeatedly until the full amount is refunded, and `refund_application_fee` and `reverse_transfer` are pro-rated — [Stripe API: Create a refund](https://docs.stripe.com/api/refunds/create)
- A refund whose transfer reversal fails for lack of connected-account balance errors immediately on destination charges — [Stripe: Charge types](https://docs.stripe.com/connect/charges)
- PayMongo refund windows: QR Ph 30 days, cards 60 days, Maya same-day full only — [PayMongo: Refunds](https://docs.paymongo.com/docs/payment-acceptance-refunds.md)
- Xendit split fees are not returned on refund — [Xendit: Split payments](https://docs.xendit.co/docs/split-payments)
- PickleballTournaments service fees are non-refundable — [pickleball.com docs](https://pickleball.com/docs/en/72000615191-tournament-pricing.html)
- A Stripe partial capture releases the remainder, and most payments allow only a single capture — [Stripe: Place a hold](https://docs.stripe.com/payments/place-a-hold-on-a-payment-method)

### Inferences

- **Deposit + balance:** take the deposit as a captured charge. Later, take the balance as a separate charge with a saved payment method, using a SetupIntent and explicit mandate text. Do not try to authorize the full amount and capture part of it later.
- **Split team payments:** use one PaymentIntent per member, linked to a team registration. On Stripe, SCT is needed only if a member's payment funds more than one recipient. The admission state machine in the draft (pending-partner/roster) fits this.
- **Waitlist auto-charge:** store consent (version, timestamp, amount cap) and charge off-session when an offer is accepted. Expect SCA/3DS `authentication_required` failures and fall back to an offer with an expiry.
- **Credits vs refunds:** credits are a ledger liability. JEIGER already has an append-only coin ledger, but coins are "non-transferable" and must avoid "cash-out semantics" (CLAUDE.md). Tournament credits should be a separate, organizer-scoped stored value with expiry. They need legal review, because gift-card and stored-value laws vary **[CONFIRM legal]**.

### Gaps

- No competitor's published refund policy template (PT, CourtReserve) was retrieved.
- No primary source on credit-vs-refund consumer law in the US or PH.

## Q5. Subscription lifecycle and app-store rules

### Takeaway

- Participant entry fees for real-world tournaments are physical services. Apple **requires** non-IAP payment for them (3.1.3(e)), and Google Play says its billing **must not** be used for them.
- The organizer's premium subscription unlocks app functionality, so it falls under IAP and Play Billing when sold in-app. Exceptions: US storefronts, where external links and buttons are now allowed on both stores, or selling only on the web without in-app calls to action outside the US.
- No source documented what platforms do when an organizer's subscription lapses mid-tournament.

### Cited Findings

- **Apple 3.1.3(e):** "If your app enables people to purchase physical goods or services that will be consumed outside of the app, you must use purchase methods other than in-app purchase to collect those payments, such as Apple Pay or traditional credit card entry." — [App Store Review Guidelines](https://developer.apple.com/app-store/review/guidelines/)
- **Apple 3.1.1:** unlocking "features or functionality within your app … subscriptions … you must use in-app purchase." — [App Store Review Guidelines](https://developer.apple.com/app-store/review/guidelines/)
- **Apple 3.1.1(a):** entitlements "are not required for developers to include buttons, external links, or other calls to action in their United States storefront apps." In all other storefronts apps may not include such calls to action without the applicable entitlement. The 3.1.3 lead-in exempts the US storefront too — [App Store Review Guidelines](https://developer.apple.com/app-store/review/guidelines/)
- The brief's "3.1.5" is **cryptocurrencies**, not physical goods. The physical-goods rule is 3.1.3(e) — [App Store Review Guidelines](https://developer.apple.com/app-store/review/guidelines/)
- **Google Play:** billing "must not be used" for payments "for the purchase of physical services," with "tickets for live events" and "gym memberships" given as examples. Subscriptions for app features or content fall under the billing requirement. Steering to other payment methods is banned unless the alternative-billing or external-link programs apply — [Google Play Payments policy](https://support.google.com/googleplay/android-developer/answer/9858738)
- **Google Play US:** after the Epic ruling, from 2025-10-29 US developers may link to external payment and offer alternative billing, with the order running until 2027-11-01. Google's programs launched 2025-12-09 with reporting and service fees — [Google: US programs](https://support.google.com/googleplay/android-developer/answer/15582165); [Android Headlines](https://www.androidheadlines.com/2025/10/google-play-store-alternative-third-party-billing-us-ruling-epic-games.html). Fee rates not confirmed **[CONFIRM]**.

### Inferences

- **Participant entry fees:** Stripe or PayMongo in-app (Payment Sheet, Apple Pay) on both stores and in all regions. This is compliant under 3.1.3(e) and Play's physical-services exception.
- **Organizer premium subscription:**
  - Simplest compliant route: sell on the web (business dashboard) and avoid in-app purchase calls to action outside the US.
  - In the US, an in-app link to web checkout is allowed on both stores; Google may charge a service fee under its program.
  - Or offer IAP too. JEIGER's PDD already has store-receipt validation, so this is possible.
  - Avoid any in-app "upgrade" button in PH storefront builds unless it is IAP. That is a region conditional, which must go through the `can()`/config pipeline, not client code (CLAUDE.md prohibition).
  - Apple 3.1.3(b) "Multiplatform Services" (unlocking web-purchased subscriptions) was not re-read verbatim **[CONFIRM]**.
- **Lapse mid-tournament:** no competitor source was found. The draft's rule — no new publish; finishing, refunding and exporting stay allowed — is a reasonable, player-protective default. It matches an `EventCompletionGrant`-style entitlement that is captured when a tournament is published. **Record it as a product decision, not a market fact.**

### Gaps

- No platform's documented lapse behaviour (PickleballTournaments, CourtReserve and others).
- Google US fee percentages for external-offer programs.
- Exact Apple US-storefront commission status after the Epic injunction.

## Q6. Admin-configurable fee schedules (effective-dated by region/plan/partner); validation of the owner draft's Payments paragraph

### Takeaway

No vendor documents a "fee rule engine" pattern for this. The sourced building blocks are:

- Stripe's per-charge `application_fee_amount` / `transfer_data[amount]`;
- the country-dependent Stripe fees under `on_behalf_of`;
- Xendit's flat or percentage split rules;
- PickleballTournaments' fixed + % with dated cut-over (2026-08-03 new vs legacy plan).

The draft's Payments paragraph is directionally right but needs four corrections or additions (see Inferences).

### Cited Findings

- PickleballTournaments applies the new fee to tournaments **opening** on or after 2026-08-03, and earlier tournaments keep the legacy plan. In effect, the fee version is pinned at tournament creation or opening — [pickleball.com docs](https://pickleball.com/docs/en/72000615191-tournament-pricing.html)
- Xendit split rules are flat or percentage with multiple routes, computed net of provider fees and VAT — [Xendit: Split payments](https://docs.xendit.co/docs/split-payments)
- With `on_behalf_of`, the fee structure follows the connected account's country — [Stripe: Charge types](https://docs.stripe.com/connect/charges)
- JEIGER's own rule: every charge resolves through `fee_schedule` (partner > plan > region > global, effective-dated), and product rules live in the `config` table — `C:\dev\jeiger\CLAUDE.md` (Money; Config)

### Inferences

**Fee-rule shape**

- Each rule has: `scope` (partner | plan | region | global), `effective_from`/`effective_to`, `fee_fixed_minor`, `fee_bps`, `min`/`max`, `payer` (player | organizer), `refundable_on` (organizer-cancel | player-withdraw | never), and `provider` (stripe | paymongo | xendit).
- Snapshot the resolved rule onto the order line, and pin it at tournament publish (the PickleballTournaments pattern), so that later admin edits never reprice existing registrations.

**Validating the draft's Payments paragraph**

1. "Direct vs destination vs SCT — must match seller-of-record": **Correct.** Add that `on_behalf_of` is what makes the organizer business of record on destination charges. Even then, disputes and refunds debit the _platform_ first ([Stripe](https://docs.stripe.com/connect/charges)), so the draft's "Payouts reconcile … disputes/reserves" needs an actual reserve or negative-balance policy.
2. "PayMongo for PH (validate approval)": **Correct and needed.** Stripe cannot onboard PH organizers as connected accounts ([Stripe Global](https://stripe.com/global), [cross-border](https://docs.stripe.com/connect/cross-border-payouts)). PayMongo child accounts need a request, approval and a registered business ([PayMongo](https://docs.paymongo.com/docs/onboarding-as-a-service.md)). Xendit xenPlatform is a viable alternative with PH split rules on by default ([Xendit](https://help.xendit.co/hc/en-us/articles/4407834246169-Can-I-make-all-fees-Xendit-fee-and-Xenplatform-fee-billed-to-sub-account)).
3. "Authorizations expire in days": **Correct.** The precise figures are 7 days for customer-initiated card-not-present and about 5 days for Visa merchant-initiated. Extended authorization goes up to 30 days only on IC+ pricing and with network and category limits that do not fit fixed fees ([Stripe](https://docs.stripe.com/payments/place-a-hold-on-a-payment-method), [Stripe ext-auth](https://docs.stripe.com/payments/extended-authorization.md?platform=web&ui=elements)).
4. "Idempotent webhooks; redirect ≠ proof": **Correct.** Add three points: there is no ordering guarantee; dedupe on event ID _and_ on `data.object.id` + `type`; and fetch the object on receipt ([Stripe](https://docs.stripe.com/webhooks)).
5. **Missing from the draft:**
   - PH refund windows by method, so refunds after 30 or 60 days need a credit or manual fallback ([PayMongo](https://docs.paymongo.com/docs/payment-acceptance-refunds.md)).
   - Xendit splits are not reversed on refund ([Xendit](https://docs.xendit.co/docs/split-payments)).
   - App-store treatment: entry fees must _not_ be IAP; organizer subscriptions are IAP-or-web ([Apple](https://developer.apple.com/app-store/review/guidelines/), [Google](https://support.google.com/googleplay/android-developer/answer/9858738)).
   - Tax: US state entry-fee taxability and PH VAT on digital services for the platform fee.
   - Prize and wager legality.
6. "Offline (manual verification, audit)": this matches PickleballTournaments' paid "escrow" / cash-registration billing, where the organizer pays the platform fee for comp and cash entries ([PT pricing](https://pickleballtournaments.com/pricing)). A worthwhile pattern: charge the organizer for offline entries so the platform fee cannot be bypassed.

### Gaps

- No public "fee rules engine" design from a competitor. Recommendations here are inference.
- Whether JEIGER's platform fee itself (a JEIGER-to-organizer or JEIGER-to-player digital service) triggers PH 12% VAT registration for JEIGER as a nonresident DSP needs PH tax counsel **[CONFIRM]**.
