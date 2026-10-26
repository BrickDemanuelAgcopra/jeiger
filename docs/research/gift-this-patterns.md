# Gift this — current patterns (TASK-192)

**Scope.** How current consumer products let a signed-in buyer send a gift to someone using only an email address, a phone number or an in-app contact. The gift is a product or a stored-value card. The comparison covers:

- recipient choice, message, design and scheduling;
- the preview before paying, fee disclosure and wallets;
- how the recipient reveals and redeems the gift;
- unavailable and failure states.

It informs PRD `HOME-5` "Gift this" and the TASK-193 redesign. Sources are official help pages, product pages, terms, first-party announcements and Stripe's docs only, all accessed 2026-10-25. A claim with no primary source says "not found".

**Source caveats:**

- help.etsy.com answered 403 to every fetch, so the rows citing [E3]–[E6] rest on the search engine's excerpt of each page.
- amazon.com's help answered 503, so [A1]–[A3] were read on Amazon's own mirror host for the same help node. Each source line gives both addresses.

## Comparison

| Dimension              | Amazon (gift orders + eGift)                                                                                                                                                                                      | Starbucks eGift                                                                                                                                                                                | Apple Gift Card                                                                                                                                                       | Uber gift card                                                          | Etsy (gift orders + gift card)                                                                                                        | Shop app  | Pinterest ⋯ menu                                                                                                                                              |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Recipient choice       | Gift order: "Let the recipient provide their address", then the recipient's email or mobile number [A4]. Gift order by email or text with no delivery address [A2]. eGift by email, text or a shareable link [A1] | iMessage: pick the recipient in a Messages thread [S1]. Email: sent on the chosen date [S2]                                                                                                    | Email, via App Store "Send Gift Card by Email" [P1]. Messages: not found                                                                                              | In-app "Send a gift" under Account [U1]. Channel: not found             | Card: SMS or email [E1]. Gift teaser: a link sent by email [E3]                                                                       | not found | n/a                                                                                                                                                           |
| Message (limits)       | Free gift message, editable until the order is in delivery [A3]. One message per item when items go to different recipients [A2]. Length: not found                                                               | Length: not found                                                                                                                                                                              | "Follow the onscreen instructions to personalize" [P1]. Length: not found                                                                                             | not found                                                               | Card: To/From ≤ 25 characters, message ≤ 5 lines, no special characters or emoji [E4]. Teaser: a note, or an audio/video message [E3] | not found | n/a                                                                                                                                                           |
| Card design / occasion | "Choose an occasion" selector: Birthday, Thank You, Congratulations, Wedding, Holiday… [A5]                                                                                                                       | "Select the design you want to send" [S1]                                                                                                                                                      | not found                                                                                                                                                             | not found                                                               | Themed artwork: birthday, wedding, seasonal, thank-you [E1]                                                                           | not found | n/a                                                                                                                                                           |
| Scheduled delivery     | eGift up to 1 year ahead. Sent 12 a.m.–6 p.m. Pacific on the day. Charged within 2 days of the date [A1]                                                                                                          | Delivered on the "requested delivery date". Charged at purchase "regardless of the date" [S2]. Limits: not found                                                                               | "Scheduled delivery" appears only in the cancellation rule [P1]. Options: not found                                                                                   | not found                                                               | Teaser goes on dispatch, right after purchase, or on a chosen date [E3][E2]                                                           | not found | n/a                                                                                                                                                           |
| Preview before paying  | not found                                                                                                                                                                                                         | not found                                                                                                                                                                                      | not found                                                                                                                                                             | not found                                                               | Teaser: the buyer picks a sneak-peek image or "keep it a surprise" [E3]                                                               | not found | n/a                                                                                                                                                           |
| Price / fees / wallets | Gift orders can hide prices on the packing slip [A2]. Fees: not found. Wallets: not found                                                                                                                         | No "activation, service, dormancy or inactivity fees" [S2]. The iMessage flow confirms with a side-button double-click (Apple Pay) [S1]                                                        | No fee stated [P2]                                                                                                                                                    | not found                                                               | Card: credit card, Apple Pay, Google Pay [E1]. Gift wrap is seller-priced, per order [E6]                                             | not found | n/a                                                                                                                                                           |
| Reveal & redemption    | The recipient accepts and picks an address from their own account, or swaps the gift for an Amazon gift card without telling the sender [A4]                                                                      | Recipient emailed; the sender is told when it is opened. The recipient adds it to an account, moves the balance to a card, or prints it for a store [S2]. iMessage shows a clickable card [S1] | Email with "Redeem"; the balance goes to the Apple Account [P1]                                                                                                       | Wallet → Add funds → Gift card → code → Uber Cash [U1]                  | Card: a code by email [E4]. Teaser: a link with status and tracking, viewable for 90 days [E3]                                        | not found | n/a                                                                                                                                                           |
| Expiry                 | not found                                                                                                                                                                                                         | No expiry [S2]                                                                                                                                                                                 | not found                                                                                                                                                             | Japan: 3 years [U2]. US: not found                                      | US cards "NEVER expire" [E1]. Some currencies: 48 months [E4]                                                                         | not found | n/a                                                                                                                                                           |
| Unavailable / failure  | Gift option unavailable → a notice [A3]. Only items fulfilled by Amazon or selected sellers [A2]                                                                                                                  | Same-day delivery only once payment is approved. Refunds only for unused eGifts with the receipt [S2]                                                                                          | Gifting is not available in some regions. The recipient needs an Apple Account in the same country or region. Ask To Buy blocks it [P1]. Cards can't be returned [P3] | Spent only where the currency matches. Not transferable once added [U1] | A US card needs a US billing address and a US recipient [E1]                                                                          | not found | n/a                                                                                                                                                           |
| Cancellation / resend  | No cancelling within 2 days of the scheduled date. A wrong date means cancel and reorder [A1]                                                                                                                     | not found                                                                                                                                                                                      | Cancel via Support up to 2 days before delivery. "Resend gift", editing the email first [P1]                                                                          | not found                                                               | A teaser can be created after purchase, from Purchases [E3]                                                                           | not found | n/a                                                                                                                                                           |
| ⋯ menu / signed out    | —                                                                                                                                                                                                                 | —                                                                                                                                                                                              | —                                                                                                                                                                     | —                                                                       | —                                                                                                                                     | —         | Mobile ⋯: Download, Add to collage, Report [I1]. Home feed ⋯: See more / fewer like this [I2]. Saving needs an account [I3]. The signed-out ⋯ menu: not found |

None of the gifting products' pages describe 3-D Secure or a declined payment. Stripe's Payment Element shows localized messages for decline codes such as `card_declined`, `insufficient_funds` and `expired_card`, and shows wallets "when possible" by default [T1].

## What the best flows share

- **A contact handle is enough.** Amazon and Etsy need only an email address or phone number; the recipient supplies anything private (an address) later [A4][E1].
- **Delivery date and purchase are separate decisions, and the charge rule is stated.** Amazon allows up to a year ahead and says when the card is charged [A1]. Starbucks charges at purchase whatever the date [S2].
- **Occasion is a first-class choice.** Amazon, Starbucks and Etsy lead with designs by occasion [A5][S1][E1].
- **Message limits are explicit where they exist.** Only Etsy publishes them [E4]. Amazon lets the buyer edit the message until delivery [A3].
- **The sender stays informed.** Starbucks says when the gift is opened [S2], Apple lets the sender resend with a corrected email [P1], and Etsy's teaser tracks the parcel [E3].
- **Redemption is one step.** Apple and Starbucks credit an account [P1][S2], Uber takes a code [U1], and Starbucks also accepts a printed card in store [S2].
- **Limits are printed up front:** region, currency, eligibility and refunds [P1][U1][E1][A2][S2].
- **Wallets appear where supported** [E1][S1][T1].

## Proposed JEIGER design

Behaviour already decided is unmarked. Each behaviour marked **(new: needs a PRD §12 row, default …)** is not yet decided. TASK-193 records it as a PRD §12 row with that default when it builds it.

**Entry.** Gift this in the card's ⋯ menu and on the product page.

- Signed out, it leads to sign-in and back (q1301).
- For a shop that cannot be paid out, it is shown disabled with "This shop isn't set up for gifts yet" (q1302).
- The phone pays on the web checkout (q474).

**1. Who.**

- JEIGER friends first, then one field for an email address or a phone number.
- One recipient per gift. **(new: needs a PRD §12 row, default one recipient; phone validated as E.164)**
- Gifting to yourself is refused. **(new: needs a PRD §12 row, default refused)**

**2. Card & message.**

- Occasion themes come from CMS/config, never hardcoded.
- The message length comes from config, with a live counter.
- The message passes Review-Before-Send before it is stored or sent. A refusal shows inline and keeps what was typed.
- An optional "Deliver on" date, run by a scheduled job (`QueueService.add` with an `idempotencyKey`).
  - Furthest date allowed: **(new: needs a PRD §12 row, default 365 days, as Amazon [A1])**.
  - Charged at purchase whatever the date: **(new: needs a PRD §12 row, default at purchase, as Starbucks [S2])**.

**3. Review.**

- Price, the gift fee from `fee_schedule`, and the total, in integer minor units, priced by the server.
- A preview of exactly what the recipient receives: theme, message, product, shop and how to redeem.
- An Edit link to each step.

**4. Pay.** Stripe's Payment Element, with wallets where available [T1]; 3-D Secure runs inside it. Every refusal keeps the form filled:

- a moderation refusal;
- an invalid recipient;
- a declined card, with Stripe's own localized message [T1];
- `payments_unavailable` (q1238);
- a shop that stops being payable mid-flow (q1302);
- a spent quota.

**5. Sent.**

- A reduced-motion-safe success state.
- It names the delivery date, or "now".
- It links to the gift in Gifts you sent.

**Recipient reveal.**

- A JEIGER friend gets an in-app notification; anyone else gets an email or SMS with a signed link.
- The reveal shows the theme, message, product, shop and redemption.
- Signing in is required to show the code, but not to preview it. **(new: needs a PRD §12 row, default sign-in for the code)**
- The code is shown as Crockford characters plus a QR. **(new: needs a PRD §12 row, default code + QR)**
- The code lives `gift.expiry_days` (config).
- A map to the shop and a thank-you reply (TASK-193).
- The shop redeems at the counter in the Business Dashboard.
- The sender is notified on redemption. **(new: needs a PRD §12 row, default on redemption only)**

**Failure and after-sale.**

- A bounced email or failed SMS tells the sender, who can correct it and resend. **(new: needs a PRD §12 row, default one resend, as Apple [P1])**
- Cancel before delivery, with a full refund until the deliver-on job runs. **(new: needs a PRD §12 row)**
- No refund after delivery and before redemption, unless the shop stops paying out. **(new: needs a PRD §12 row)**
- A shop that closes or delists before redemption: an automatic refund. **(new: needs a PRD §12 row)**
- A recipient region the shop does not serve is refused at Who by the `can()` geo step. **(new: needs a PRD §12 row)**

## Sources

- [A1] Manage Your eGift Card Delivery — Amazon Customer Service — https://www.amazon.com/gp/help/customer/display.html?nodeId=GNMZF6AH6A39HP9M (503; read on https://digprjsurvey.amazon.com/csad/help/node/GNMZF6AH6A39HP9M) — accessed 2026-10-25
- [A2] Gift Orders — Amazon Customer Service — https://www.amazon.com/gp/help/customer/display.html?nodeId=GJWJ8P5D7RYLC29Y (read on https://digprjsurvey.amazon.com/csad/help/node/GJWJ8P5D7RYLC29Y) — accessed 2026-10-25
- [A3] Send a Gift — Amazon Customer Service — https://www.amazon.com/gp/help/customer/display.html?nodeId=GSBVPNCXBREXPVA6 (read on https://digprjsurvey.amazon.com/csad/help/node/GSBVPNCXBREXPVA6) — accessed 2026-10-25
- [A4] Amazon's new mobile shopping feature makes gifting convenient — About Amazon (no year on the page) — https://www.aboutamazon.com/news/retail/amazons-new-mobile-shopping-feature-makes-gifting-convenient — accessed 2026-10-25
- [A5] Amazon.com eGift Card (Instant Email or Text Delivery) — product page — https://www.amazon.com/Amazon-Amazon-com-eGift-Cards/dp/BT00DC6QU4 — accessed 2026-10-25
- [S1] Starbucks Gift Card – Ways to Gift — https://www.starbucks.com/how-to-gift-a-starbucks-gift-card — accessed 2026-10-25
- [S2] Starbucks Card Terms & Conditions (eGift) — https://www.starbucks.com/terms/manage-gift-cards — accessed 2026-10-25
- [P1] Gift apps, media and more from Apple — Apple Support — https://support.apple.com/en-us/118401 — accessed 2026-10-25
- [P2] Apple Gift Cards — Apple Store — https://www.apple.com/shop/gift-cards — accessed 2026-10-25
- [P3] Apple Store Help: Gifting — https://www.apple.com/shop/help/gifting — accessed 2026-10-25
- [U1] Buy Uber Gift Cards for Eats and Rides — https://www.uber.com/us/en/gift-cards/info/ — accessed 2026-10-25
- [U2] How to purchase and use Uber gift cards — Uber Help (Japan) — https://help.uber.com/riders/article/how-to-purchase-and-use-uber-gift-cards?nodeId=f3fe86a2-49d4-408a-a693-6efae664053c — accessed 2026-10-25
- [E1] Etsy Gift Cards for Every Occasion — https://www.etsy.com/giftcards — accessed 2026-10-25
- [E2] 3 Exciting Updates to Gifting On Etsy — Etsy Community announcement — https://community.etsy.com/t5/Announcements/3-Exciting-Updates-to-Gifting-On-Etsy/m-p/145474572 — accessed 2026-10-25
- [E3] I Received an Email About a Gift Teaser from Etsy — Etsy Help — https://help.etsy.com/hc/en-us/articles/19153691317399-I-Received-an-Email-About-a-Gift-Teaser-from-Etsy (403; search-index excerpt) — accessed 2026-10-25
- [E4] How to Buy an Etsy Gift Card — Etsy Help — https://help.etsy.com/hc/en-us/articles/115015521288-How-to-Buy-an-Etsy-Gift-Card (403; search-index excerpt) — accessed 2026-10-25
- [E5] How to Buy a Gift on Etsy — Etsy Help — https://help.etsy.com/hc/en-us/articles/20646657966231-How-to-Buy-a-Gift-on-Etsy (403; search-index excerpt) — accessed 2026-10-25
- [E6] How to Offer Gift Services — Etsy Help — https://help.etsy.com/hc/en-in/articles/360000343168-How-to-Offer-Gift-Services (403; search-index excerpt) — accessed 2026-10-25
- [I1] Interact with Pins — Pinterest Help — https://help.pinterest.com/en/article/interact-with-pins — accessed 2026-10-25
- [I2] See more or fewer recommended Pins — Pinterest Help — https://help.pinterest.com/en/article/hide-a-pin-on-your-home-feed — accessed 2026-10-25
- [I3] Pinterest Help Center — https://help.pinterest.com/en (search-index excerpt: an account is needed to save ideas and build boards) — accessed 2026-10-25
- [T1] Stripe Payment Element — Stripe Docs — https://docs.stripe.com/payments/payment-element — accessed 2026-10-25

**Not verified.**

- No official Shop-app page on gifting was found; every result was a third-party merchant app.
- No help page covers Pinterest's signed-out ⋯ menu, and no screenshot was taken signed out.
- Not stated on any official page:
  - message lengths for Amazon, Starbucks and Apple;
  - Starbucks' scheduling window;
  - Apple's Messages channel;
  - Amazon's acceptance deadline and wallets;
  - Uber's US delivery channel and scheduling;
  - 3-D Secure in any gifting flow.
