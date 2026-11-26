# Tournament/competition features of Reclub, CourtPlay, PicklePairs and Crew (as researched 2026-11-25)

Scope note: none of the four is a full tournament-operations product of the kind sketched in the owner's draft (paid entries, merchant-of-record payments, court scheduling engine, disputes). All four are social/open-play tools that have added competition formats on top. Several names are ambiguous; identification is under each question below. Where facts come from my own inspection of a site's shipped JavaScript (PicklePairs), that is stated. Page content was read on 2026-11-25 unless noted.

## Q1. Which product is meant by each name (disambiguation)?

### Takeaway

"Reclub" is unambiguous (Reclub PBC, reclub.co). "CourtPlay" is the renamed **Pikel** app by Plyvo Apps LLC. "PicklePairs" is the web app at picklepairs.com; a different iOS app is called "Pickle Pair". No product is literally called "Crew Pickleball Club"; the closest sports-competition match is **The Crew** (rulethecrew.com), a pickleball organizer app.

### Cited Findings

- Reclub: iOS listing "Reclub - Social Sports Nearby", developer Reclub PBC — [App Store](https://apps.apple.com/us/app/reclub-social-sports-nearby/id1323924315)
- CourtPlay: Google Play package is `com.plyvo.pikel`, titled "CourtPlay - Pickleball & Padel" — [Google Play](https://play.google.com/store/apps/details?id=com.plyvo.pikel). The iOS listing id6760790860 is titled "CourtPlay - Pickleball & Padel", subtitle "Tennis, Club, League, DUPR", developer Plyvo Apps LLC; reviews and release notes still call it "Pikel" — [App Store](https://apps.apple.com/app/pikel/id6760790860). A search listing still shows the older name "Pikel: Pickleball Tennis Padel App" — [App Store](https://apps.apple.com/us/app/pikel-pickleball-dupr-sync/id6760790860)
- Products with similar names that are _not_ CourtPlay: CourtPro (racket-sports app) — [App Store](https://apps.apple.com/us/app/courtpro/id6747027287); Courtiplay (court booking and player matching for venues) — [Courtiplay](https://product.courtiplay.com/en); PB Play — [App Store](https://apps.apple.com/us/app/pb-play/id1455799642); CourtSync Pickleball — [App Store](https://apps.apple.com/us/app/courtsync-pickleball/id6761341376)
- PicklePairs: picklepairs.com, page title "PicklePairs - Smart Pickleball Tournament Manager", meta description "Advanced pickleball tournament management with smart pairing algorithms" — [picklepairs.com](https://www.picklepairs.com/) (read from the HTML)
- Products with similar names that are _not_ PicklePairs: "Pickle Pair", an iOS open-play matchmaker by Randy Castle, "up to 8 courts and 36 players", free (the listing returned 404 when fetched; this comes from search snippets) — [App Store](https://apps.apple.com/us/app/pickle-pair/id6749812337); pickle-pair.com — [site](https://pickle-pair.com/); PicklPair (finds DUPR-rated players) — [site](https://picklpair.com/); PicklePairUp.com (Cincinnati) — [Nextdoor](https://nextdoor.com/pages/picklepairupcom-cincinnati-oh/)
- Crew: "Pickleball Organizer: The Crew" (`com.thecrew.app`) — [Google Play](https://play.google.com/store/apps/details?id=com.thecrew.app); vendor site "The Crew: Run your weekly pickleball game in one app" — [rulethecrew.com](https://rulethecrew.com/). Searches also return many single-club white-label apps such as "Club Pickleball USA" and "Community Pickleball Club" — [App Store](https://apps.apple.com/us/app/id6504183230), [App Store](https://apps.apple.com/us/app/id6758109748)

### Inferences

- If the owner meant a specific physical venue called "Crew Pickleball Club", I could not find it. The Crew is the only product that fits "Crew" plus pickleball competitions.
- The owner may have meant Pickle Pair (iOS) rather than PicklePairs (web). Both are open-play pairing tools, so the conclusions below hold for either. I profiled the web product in depth.

### Gaps

- I found no company or registration details for PicklePairs. Its CSP allows calls to `teacherlytics.net`, which may be the developer's other product (an inference only).
- The developer company and home region of The Crew are not stated on its site.

## Q2. Sports and competition formats supported

### Takeaway

Reclub is the only multi-sport platform here: it claims 59 sports, and its formats are pool play to single elimination, round robin, single elimination, plus Mexicano, Americano and Social Ladder in meets. CourtPlay covers pickleball, tennis and padel with "16 formats", including King of the Court and MLP-style teams. PicklePairs and The Crew are pickleball-only rotating-partner or round-robin tools. None of the four documents double elimination, consolation draws or Swiss.

### Cited Findings

**Reclub**

- "Reclub supports 59 different sports"; it is active in "35+ countries" — [Reclub Pickleball FAQ](https://pickleball.reclub.co/faq)
- The App Store description names pickleball, volleyball, football and padel, and lists "round robins, leagues, drop-ins, tournaments, brackets, registration". Americano-format meets appear in the version notes — [App Store](https://apps.apple.com/us/app/reclub-social-sports-nearby/id1323924315)
- Help center formats: Pool Play (groups play everyone in the group, and results set seeding or advancement to a knockout), Single-Elimination, and Round Robin (every participant plays every other once) — [Reclub Help: competition formats](https://help.reclub.co/hc/reclub-help/articles/1765846219-what-competition-formats-does-reclub-support)
- FAQ wording: "Round Robin: each team plays each other once, no single elimination playoff"; "Pool: … followed by a single-elimination playoff" — [Reclub FAQ](https://pickleball.reclub.co/faq)
- The Match Generator for meets (social play) supports custom matches (teams or individuals, a set number of rounds and courts, participants chosen manually) and generated formats. Social Ladder and (Team) Mexicano allow "continuous play": the host can generate the next match for empty courts "as long as there are eligible players available" — [Reclub Help: Match Generator](https://help.reclub.co/hc/reclub-help/articles/1769552961-match-generator)
- The competition generator supports "singles, fixed pairs, and rotating partners" — [Reclub Help: competition schedule](https://help.reclub.co/hc/reclub-help/articles/1765846183-competition-schedule-generator)
- The help center has a page titled "How to generate matches for large groups (more than 32 players/12 teams)", which implies a generator limit of 32 players or 12 teams — [Reclub Help: Host category](https://help.reclub.co/hc/reclub-help/en/categories/host)
- A marketing testimonial credits the "Team generator"; the site also cites volleyball and flag football — [reclub.co](https://reclub.co)

**CourtPlay (Pikel)**

- Pickleball, tennis and padel; "16 formats including round robin, mixer, king of the court, MLP-style teams"; one-off games, weekly games, leagues and tournaments; "pool play, brackets, podiums, season standings, team nights" — [App Store](https://apps.apple.com/app/pikel/id6760790860)
- The Google Play listing says it "runs your pickleball, tennis or padel night", covering round robins, leagues and tournaments — [Google Play](https://play.google.com/store/apps/details?id=com.plyvo.pikel)

**PicklePairs (picklepairs.com)**, from strings in its JavaScript bundle (`/assets/index-BPPIffSg.js`, fetched 2026-11-25) — [picklepairs.com](https://www.picklepairs.com/)

- Pickleball doubles only; at least 4 players are needed to start.
- Four modes:
  - **Classic**: "Balanced matchmaking for maximum variety. No repeat partners or opponents until all combinations are used. No ratings."
  - **King of the Hill (KOTH)**: "Skill-based matchmaking pairs players by rating", session-only ratings starting at 1000, with underdog, position and "big match" bonuses.
  - **Prestige**: profile-linked "Pickle Pair Power" ratings. These are official only when all four players are linked profiles.
  - **Pre-Gen**: "Generate all tournament rounds upfront… Rounds are locked after generation."
- Leaderboard ranking by win percentage, victory points or a custom column order. It also has sit-outs, a look-ahead preview of the next round, printable PDF and PNG brackets, podium and trophy images, and live rooms ("Host a live room so everyone on the courts can see pairings, enter scores, and watch standings update in real time").

**The Crew**

- "Built for pickleball only"; it generates "round robin brackets for doubles play"; recurring weekly games — [rulethecrew.com](https://rulethecrew.com/)
- Standings accumulate wins, losses and point differential across weeks — [Google Play](https://play.google.com/store/apps/details?id=com.thecrew.app) (search snippet; the page body did not render on fetch)

### Inferences

- None of the four offers sport-specific scoring models (sets, ends, frames, golf strokes) for tennis, bowling, golf, basketball, volleyball or table tennis. Reclub is multi-sport in its _community_ layer, but its competition engine is a generic team or player W/L engine.
- "Mexicano", "Social Ladder", "KOTH" and "rotating partners" are open-play social formats, separate from bracketed tournaments. That matches the owner's draft, which treats rotating-partner social play as a distinct format.

### Gaps

- I found no documentation of double elimination, consolation, Swiss, age or gender division structures, or team ties with rubbers on any of the four.
- The full list of CourtPlay's 16 formats is not published on the listing.

## Q3. Registration: free or paid entries, partners, waitlists, approval, rating gating, capacity

### Takeaway

Registration across all four is RSVP or join-request style. Waitlists exist (Reclub, CourtPlay, The Crew) and Reclub has host approval. None documents partner registration with acceptance, a partner-finder for tournaments, DUPR or rating-gated eligibility, or age or gender divisions. Paid entries are handled off-platform at best.

### Cited Findings

- Reclub: "If a meet is full, you can request to join and if approved, you will be automatically added to the waitlist". With auto-approve on, the waitlist is first-come-first-served and spots open automatically. Hosts choose whether to auto-approve — [Reclub FAQ](https://pickleball.reclub.co/faq)
- Reclub: competitions are created from the "+" button on a club's activities tab, and members are notified on publish — [Reclub FAQ](https://pickleball.reclub.co/faq)
- Reclub help center pages exist for "How do I add Admins, Hosts, or Referees?" (club, meet and competition), "create tags for club members" and "multi-location club" — [Reclub Help: Host](https://help.reclub.co/hc/reclub-help/en/categories/host)
- Reclub players can request that unlisted sports be added — [Reclub FAQ](https://pickleball.reclub.co/faq)
- Reclub skill labels are not enforced: a Cebu-area player reported a "beginner-friendly" open play that was full of advanced players (one anecdote) — [Threads](https://www.threads.com/@gierichocruz/post/DT6Klu5EwMd/since-im-new-to-the-reclub-app-im-curious-san-nanggagaling-ung-parang-profile)
- CourtPlay: "one-tap RSVP with an automatic waitlist"; invites by link or QR code; game discovery on a list or map — [App Store](https://apps.apple.com/app/pikel/id6760790860)
- The Crew: one-tap RSVPs. When someone cancels, the next waitlisted player can claim the spot, with automatic promotion. Invites by 8-character code, link or contacts. Free plan: up to 20 players per group — [rulethecrew.com](https://rulethecrew.com/)
- PicklePairs: players are typed in (comma or line separated) or join a live room with a session code ("Enter a session code to watch or join as a player"). Free plan: 20 players and 4 courts per session — [picklepairs.com bundle](https://www.picklepairs.com/)

### Inferences

- The owner's draft entry workflow (partner invitation and acceptance, a provisional "partner-needed" entry, eligibility checks, waitlist offers that expire) is materially beyond all four. That is a differentiation opportunity, not table stakes set by these competitors.

### Gaps

- I found nothing on doubles partner-registration flows, partner-finder lists for tournaments, DUPR or UTR minimums or maximums for entry, or age or gender divisions on any of the four.

## Q4. Payments: merchant of record, providers, fees, payouts, refunds, offline payments

### Takeaway

None of the four processes tournament entry fees. Reclub explicitly does not process money: players pay hosts directly (bank or e-wallets such as GCash) and upload receipt screenshots, which hosts verify. Reclub charges no fees and offers no refunds. CourtPlay and The Crew document no payments. PicklePairs uses Stripe only for its own Pro subscription.

### Cited Findings

- Reclub: "Reclub doesn't process payments: money goes directly from the player to the host or payment collector, outside the app"; "Reclub doesn't check that receipts are genuine"; "Reclub can't reverse or refund a payment made to a host"; "Reclub doesn't charge fees or commissions, because it never handles the money" — [Reclub Help: How do payments work](https://help.reclub.co/hc/reclub-help/articles/1765845748-how-do-payments-work-in-recub)
- Reclub: hosts add bank accounts or e-wallets under Settings > Payment methods. Hosts can assign a "Payment Collector" role. Payment features are now free for all users and "no longer a Supporter benefit". There is a help article "Why is the Payment tab missing from a meet I'm hosting?" — [Reclub Help: Payment category](https://help.reclub.co/hc/reclub-help/en/categories/payment)
- **Conflict or dated information:** the older Reclub FAQ says "Reclub does not support payments yet, but it is in the roadmap" and that receipt access is for Supporter hosts — [Reclub FAQ](https://pickleball.reclub.co/faq). A competitor's comparison (PickleLobby) claims Reclub takes 3–5% of player fees — [PickleLobby](https://www.picklelobby.app/). Both are contradicted by the current help center, which says it is free and has no fees. Treat the PickleLobby claim as unverified.
- Context: PayMongo (Philippines) lists cards at 3.125% + ₱13.39, QR Ph at 1.34% and GCash at 2.23% (plus VAT), pay-as-you-go — [PayMongo pricing](https://www.paymongo.com/en/pricing). This is not integrated with any of the four.
- PicklePairs: "Pro renews until canceled. Stripe handles payment details; PicklePairs stores subscription status, not card numbers". Local-currency checkout uses Stripe conversion when supported — [picklepairs.com bundle](https://www.picklepairs.com/)
- CourtPlay: listed as free with no in-app purchases; the listing describes no payment features — [App Store](https://apps.apple.com/app/pikel/id6760790860)
- The Crew: payments or dues collection are not mentioned on the site — [rulethecrew.com](https://rulethecrew.com/)

### Inferences

- In the Philippines and SE Asia, the established norm (via Reclub) is off-platform GCash or bank transfer, with a screenshot as proof and manual checking by the host. An in-app PayMongo flow with a real ledger and refunds would be a clear step up. The owner's draft also lists offline payment with manual verification, which matches what Reclub users already do.

### Gaps

- I found no payout, refund-policy or merchant-of-record documentation for CourtPlay or The Crew, because they have no payments.

## Q5. Organizer monetization and gating

### Takeaway

All four make tournament or competition creation free. Monetization is player or organizer cosmetic and analytics subscriptions: Reclub Supporter at about $2.99 a month or $29.99 a year in the US, PicklePairs Pro at $1.99 a month or $19.99 a year, and Crew Plus at $29 a year for organizers. CourtPlay is free with no IAP. No one gates tournaments behind a club plan or charges per event.

### Cited Findings

- Reclub is "free to use" — [Reclub FAQ](https://pickleball.reclub.co/faq). Supporter IAPs in the US: monthly $2.99, annual $29.99 — [App Store](https://apps.apple.com/us/app/reclub-social-sports-nearby/id1323924315). Search snippets also show $1.99 a month and $19.99 a year options, an Australian listing at AUD 4.99 and 49.99, and an FAQ saying the price is about $20–30 a year depending on store region — [Reclub FAQ](https://pickleball.reclub.co/faq) (snippet), [App Store AU](https://apps.apple.com/au/app/reclub-social-sports-nearby/id1323924315)
- Reclub Supporter benefits: ad-free, a badge, stickers, advanced stats, full Street Cred leaderboards, permanent match history, and the names of people who gave you Kudos. It is billed via App Store or Google Play, and refunds go through Apple on iOS or are handled directly by Reclub on Android — [Reclub Help: Payment category](https://help.reclub.co/hc/reclub-help/en/categories/payment)
- CourtPlay: "Free", no in-app purchases listed, "free with no ads" — [App Store](https://apps.apple.com/app/pikel/id6760790860)
- PicklePairs Free compared with Pro (from the comparison table in the bundle) — [picklepairs.com bundle](https://www.picklepairs.com/):

  | Limit                   | Free                       | Pro       |
  | ----------------------- | -------------------------- | --------- |
  | Live rounds per session | 8                          | Unlimited |
  | Matches per session     | 16 live / 20 pre-generated | Unlimited |
  | Saved cloud sessions    | 1 active                   | Unlimited |
  | Cloud history           | 30 days                    | Extended  |
  | Players per session     | 20                         | —         |
  | Courts per session      | 4                          | —         |
  | Co-hosts per room       | 1                          | Unlimited |
  | Ads                     | Possible                   | None      |

  Prices: "$1.99 USD/month" and "$19.99 USD/year (Save 16%)".

- The Crew Free plan covers unlimited scheduling, brackets, scoring, waitlists, DUPR and chat, with up to 2 organized groups and 20 players per group. **Crew Plus at $29/year** adds unlimited crews and roster size, cross-session standings, player stats, head-to-head and partner history, streaks and priority support. "Only the organizer pays. Players never do" — [rulethecrew.com](https://rulethecrew.com/)

### Inferences

- Among these four, the paid tier never unlocks the ability to run a tournament. It unlocks scale (crews, players, rounds), analytics, history or ad removal. A JEIGER plan that gates tournament creation itself would be stricter than these competitors. It would need to be justified by real payment processing, scheduling and operations features that they lack.
- These price points ($20–30 a year) set the market expectation for social organizers. Full tournament software such as Pickleheads charges more: Pickleheads Pro is $24.99 a month or $249.99 a year, with a $5 per-round-robin IAP — [Pickleheads pricing](https://www.pickleheads.com/pricing) (outside scope, for comparison only).

### Gaps

- I did not find a Philippine-peso price for Reclub Supporter.

## Q6. Operations: draws, seeding, scheduling, check-in, scoring, disputes, standings, notifications, DUPR

### Takeaway

Reclub has the most complete competition operations of the four:

- generated brackets and round-robin pairings
- manual seeding and standings adjustment
- mid-tournament format changes
- reorderable tiebreakers
- match finalization
- podium overrides
- a referee role
- DUPR submission by verified DUPR club Directors or Organizers

Its scheduling is explicitly _not_ automatic: hosts enter match times by hand, and there is no court assignment. CourtPlay offers courtside live scoring with DUPR sync. The Crew offers live scoring and DUPR submission. PicklePairs offers live rooms, score confirmation and its own ratings, with no DUPR.

### Cited Findings

**Reclub**

- "Match Generator, not a fully automated scheduling engine". The steps are: generate matches in the Matches tab, then open each match and enter its date and time manually. The order follows those times. No court-assignment feature is described — [Reclub Help: competition schedule](https://help.reclub.co/hc/reclub-help/articles/1765846183-competition-schedule-generator)
- The older FAQ says the schedule generator does not exist yet, so match order is random and a team may play back-to-back — [Reclub FAQ](https://pickleball.reclub.co/faq)
- Tiebreakers are applied in a host-defined order (Matches > Format > Tiebreaker Priority, drag to reorder):
  1. Win-Loss Points
  2. Head-to-Head
  3. Games Won
  4. Score Differential

  Only Finalized matches count. Mid-tournament changes need "Request Support > Recalculate". For complex three-way ties, contact support — [Reclub Help: tiebreakers](https://help.reclub.co/hc/reclub-help/articles/1765846345-change-the-order-of-tiebreakers-in-tournament)

- Other help article titles that show operational capabilities: "Adjust teams standings/seedings in competition", "Modify the format in mid-tournament", "How to remove prizes in competition" (removing 2nd or 3rd prizes), "Finalize matches", "How to fix competition matches or scheduling issues", "How to override recipient or update the podium", "Understanding scoring formats: Sideout vs. Rally", "Can I recover a cancelled meet?", "How to correct submitted DUPR scores?" — [Reclub Help: Host](https://help.reclub.co/hc/reclub-help/en/categories/host)
- DUPR rules:
  - Only a Director or Organizer of a DUPR club can submit.
  - The club must link its 10-digit DUPR Club ID under Club Settings > Integrations > DUPR > Sync.
  - Unverified requests go to Reclub Support to connect manually.
  - To add an organizer, the person must first be a Reclub club admin; a DUPR Director then adds them on desktop.

  [Reclub Help: DUPR submission](https://help.reclub.co/hc/reclub-help/articles/1765844449-how-can-i-submit-matches-to-dupr)

- DUPR rating changes take up to 24 hours to appear in Reclub; "only the match host can submit" — [Reclub FAQ](https://pickleball.reclub.co/faq)
- Score entry uses a scorepad or keyboard. "Total Set Points" (padel only) auto-fills the opponent's score — [Reclub Help: Match Generator](https://help.reclub.co/hc/reclub-help/articles/1769552961-match-generator)
- Members are notified when a competition is published — [Reclub FAQ](https://pickleball.reclub.co/faq)

**CourtPlay**

- "Courtside scoring" updates standings live. It has an in-app CourtPlay rating built from games played, plus a linked DUPR rating that stays in sync (DUPR sync is for pickleball). "CourtPlay AI" drafts a game from a voice or text request. It has club, group and game chats — [App Store](https://apps.apple.com/app/pikel/id6760790860), [Google Play](https://play.google.com/store/apps/details?id=com.plyvo.pikel)

**The Crew**

- Push notifications and calendar sync; live scoring "from any phone"; standings update automatically; session history. It is an official DUPR integration, free: players optionally link DUPR and match scores are "sent to DUPR after games" — [rulethecrew.com](https://rulethecrew.com/)

**PicklePairs** (bundle strings) — [picklepairs.com](https://www.picklepairs.com/)

- Live rooms let everyone on the courts see pairings, enter scores and watch standings.
- Per-round "Submit Round Scores" and "Submit All Scores".
- A "Propose corrected scores (optional)" flow, which is a lightweight dispute or correction mechanism.
- "Stats will be rolled back for all registered players" on reversal.
- Exports as PDF or PNG, plus JSON data export and import.
- Sessions can be shared for 7 days.
- No DUPR references were found. Ratings are its own Prestige and KOTH system.

### Inferences

- Check-in, court call-up and dispatch, referee scorekeeping flows, protest windows and score disputes requiring confirmation by both sides are absent or undocumented in all four. Reclub has a "Referee" role but its scoring permissions are undocumented.
- Reclub's need for support-mediated recalculation, along with its limit of 32 players or 12 teams, signals that its engine is not robust for large events.

### Gaps

- I could not find whether Reclub, CourtPlay or The Crew require opponent confirmation of scores before finalization.
- I found no documentation of check-in or court assignment in any of the four.

## Q7. Admin and config: scoring settings, templates, duplication

### Takeaway

Configuration is thin. Reclub exposes side-out or rally scoring, padel set-point totals, tiebreak order and recurring meets. PicklePairs exposes matchmaking mode, rating bonuses and display settings. Configurable game-to-11, 15 or 21, win-by-2, games per match and time caps are not documented for any of the four.

### Cited Findings

- Reclub: a "Sideout vs. Rally" scoring-format article exists — [Reclub Help: Host](https://help.reclub.co/hc/reclub-help/en/categories/host). "Total Set Points" exists for padel only — [Reclub Help: Match Generator](https://help.reclub.co/hc/reclub-help/articles/1769552961-match-generator). Recurring meets automate weekly activities at the same date, time and place — [Reclub FAQ](https://pickleball.reclub.co/faq)
- PicklePairs settings in the bundle include a custom keypad, auto-focus, bracket naming style, KOTH details, and underdog, position and big-match bonus settings. A keypad target affects score entry ("Keypad target changed"), and single-digit scores of 2–14 are accepted — [picklepairs.com bundle](https://www.picklepairs.com/)
- CourtPlay: "weekly games" (recurring) — [App Store](https://apps.apple.com/app/pikel/id6760790860)
- The Crew: recurring weekly games — [rulethecrew.com](https://rulethecrew.com/)

### Gaps

- None of the four documents event templates or "duplicate tournament". Points-to-win, win-by and games-per-match options were not found in public documentation.

## Q8. Regions, platforms, reviews and limitations

### Takeaway

Reclub is global and strongest in SE Asia, especially the Philippines, where "Reclub Verified venues" launched first. It has a Vietnamese-language help center and is app-first. CourtPlay is a fast-shipping new US app with 116 ratings. The Crew and PicklePairs are small US-oriented tools; PicklePairs is a web PWA. The main complaints are about Reclub: reliability, notifications and login.

### Cited Findings

- Reclub 3.0.0 (Nov 1, 2026) introduced "Reclub Verified venues, starting in the Philippines". Version 3.3.0 (about Nov 24, 2026) adds preview images for competition links and fixes "saves tournament edits". It is rated 4.8 out of 5 from 862 ratings on the US App Store — [App Store](https://apps.apple.com/us/app/reclub-social-sports-nearby/id1323924315)
- The Reclub help center is offered in English and Vietnamese (vi_VN), built on Chatwoot — [Reclub Help](https://help.reclub.co/hc/reclub-help/articles/1765846219-what-competition-formats-does-reclub-support)
- Reclub complaints:
  - Meet notifications are unreliable (no badge or alert), so a US club abandoned the app.
  - Event chats fail to load (January 2025).

  [App Store](https://apps.apple.com/us/app/reclub-social-sports-nearby/id1323924315)

- More Reclub complaints, from search-summarized reviews:
  - A Play Store user (rated 4.7 from about 25.2K reviews) could not log in or load clubs or RSVPs after an update; another saw freezes and blank screens.
  - A Philippine App Store user was logged out, and a new account was created despite a paid Supporter subscription.

  [Google Play](https://play.google.com/store/apps/details?id=co.reclub&hl=en_IN), [App Store PH](https://apps.apple.com/ph/app/reclub-social-sports-nearby/id1323924315)

- CourtPlay: rated 4.9 from 116 ratings. Releases ship every few days (1.4.2 on Aug 27 through 1.5.18 on Nov 7, 2026). Reviews praise format support, DUPR sync and responsive support, including from a first-time MLP tournament organizer — [App Store](https://apps.apple.com/app/pikel/id6760790860)
- The Crew: iOS and Android — [rulethecrew.com](https://rulethecrew.com/)
- PicklePairs: a web app with PWA meta tags (`apple-mobile-web-app-capable`), Google sign-in, and AdSense on the free tier — [picklepairs.com](https://www.picklepairs.com/) (HTML and CSP)

### Gaps

- I found no reviews of PicklePairs or The Crew, and no Reddit discussion of any of the four about tournaments.

## Q9. Owner draft assumptions confirmed or contradicted

### Takeaway

The draft's assumption that SE Asian organizers need local payment handling and offline proof of payment is **confirmed** (Reclub's GCash and receipt-screenshot model). Its implicit assumption that competitors set a high bar for tournament operations is **contradicted**: these four are social-play tools without integrated payments, scheduling engines, partner flows or multi-sport scoring.

### Cited Findings

- **Confirms "offline payment with manual verification" as a real mode.** Reclub's whole payment model is off-platform transfer, a receipt upload and host verification, with no refunds through the platform — [Reclub Help](https://help.reclub.co/hc/reclub-help/articles/1765845748-how-do-payments-work-in-recub)
- **Confirms that rotating-partner, Mexicano and KOTH social formats are separate from bracketed tournaments.** Reclub separates the meet Match Generator (Mexicano, Social Ladder) from competitions — [Reclub Help: Match Generator](https://help.reclub.co/hc/reclub-help/articles/1769552961-match-generator). PicklePairs separates Classic and KOTH from Pre-Gen — [picklepairs.com](https://www.picklepairs.com/)
- **Confirms the "DUPR submission when authorized" nuance.** Reclub requires a DUPR club and Director or Organizer authorization, and has a correction flow for wrongly submitted scores — [Reclub Help: DUPR](https://help.reclub.co/hc/reclub-help/articles/1765844449-how-can-i-submit-matches-to-dupr)
- **Confirms the need for a tiebreak builder with ordered criteria.** Reclub ships a reorderable tiebreaker list, but three-way ties are escalated to support — [Reclub Help: tiebreakers](https://help.reclub.co/hc/reclub-help/articles/1765846345-change-the-order-of-tiebreakers-in-tournament)
- **Confirms that generation, scheduling and dispatch should be separate.** Reclub generates matches but leaves scheduling to manual time entry — [Reclub Help: schedule](https://help.reclub.co/hc/reclub-help/articles/1765846183-competition-schedule-generator)
- **Contradicts "subscribe, then run tournaments" as market practice.** All four allow tournament or competition creation free, and paid tiers buy scale or analytics: Crew Plus at $29 a year, PicklePairs Pro at $1.99 a month or $19.99 a year, Reclub Supporter at about $2.99 a month or $29.99 a year — [rulethecrew.com](https://rulethecrew.com/), [picklepairs.com](https://www.picklepairs.com/), [App Store](https://apps.apple.com/us/app/reclub-social-sports-nearby/id1323924315)
- **PayMongo for the Philippines is not used by any of these four.** No competitor here validates that integration path. PayMongo's public rates are 1.34% for QR Ph, 2.23% for GCash, and 3.125% + ₱13.39 for cards — [PayMongo pricing](https://www.paymongo.com/en/pricing)

### Inferences

- For JEIGER's paid-subscriber organizer tournaments, the defensible value over these four is:
  - integrated paid entry with a ledger, refunds and payouts (PayMongo or GCash in PH)
  - partner and doubles registration states
  - automatic court scheduling
  - score confirmation and disputes
  - sport-specific rulesets beyond pickleball, tennis and padel

  These four do not cover any of them, so the free-creation norm they set applies mainly to casual round robins. JEIGER could keep casual round robins and open-play formats free to compete, and gate the operations-heavy tournament features.

### Gaps

- The draft cites references [26–44] without a source list, so I could not check which vendors the owner's assumptions came from.
