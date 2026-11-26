# SportLync, SliceWin and CourtReserve: tournament and competition features (researched 2026-11-25)

Scope note: the research used about 20 tool calls: web search, official sites, help centres, App Store listings and one vendor idea board. Capterra returned HTTP 403, and searches found no Reddit threads. Third-party roundups (ZipDo, gitnux, Reserving.ai) were treated as weak secondary sources. The App Store "version history" entries show day and month but no year. The surrounding evidence (copyright lines, the 2.2.0 rebrand) puts the SportLync entries in 2025–2026 and the SliceWin 1.4–1.7 entries in 2025–2026. This is an inference.

## 1. Identity: which products these names refer to

### Takeaway

All three products exist, but only SliceWin and CourtReserve are real competition tools. SportLync (formerly GolfLync) is a social partner-finding and club-community app. It has events and RSVPs but no tournaments, leagues, ladders or payments. SliceWin is a small, single-developer tournament, ranking and court-booking app for racket sports. CourtReserve is a large club-management SaaS for racket sports. It has events and programming, team registration, Flex Leagues, and ladders and rankings, but as of late 2026 it has **no native tournament or bracket manager** (one is "In Progress").

### Cited Findings

- SportLync's App Store listing: "SportLync: Find Sport Partners". The seller is GolfLync Corp and the copyright holder Sportlync Inc. It is rated 4.5 from 774 ratings and claims "over 170,000 athletes". Version 2.2.0 renamed GolfLync to SportLync and added AI matchmaking. Version 2.5.3 added multi-sport support (running, cycling, swimming, soccer, basketball, hiking on top of golf, tennis and pickleball). — [App Store](https://apps.apple.com/us/app/sportlync-find-sport-partners/id1618788903)
- The SportLync blog says it "does not process member payments". It also says it does not do large-scale league administration and does not model fixtures or team-vs-team seasons. It describes itself as built for social sports without scheduled games. — [SportLync vs TeamSnap](https://sportlync.com/blog/sportlync-vs-teamsnap)
- A plain search for "SportLync tournament app" returned no SportLync tournament product. The near-miss names were "SportSync" (a team-management app) and "SportsLink" (a Charlotte NC sports-and-social league operator, unrelated). — [search results incl. SportsLink](https://sportslinkus.com/sports-leagues/pickleball)
- SliceWin's developer is Brendan Robert. The app is free with in-app purchases: "Pro Monthly" ₹699 and "Pro Yearly" ₹5,900 on the Indian storefront. It had only 2 ratings (4.5) on that storefront. — [App Store IN](https://apps.apple.com/in/app/slicewin-tournament-ranking/id6739847140)
- A plain search for "SliceWin tournament" returned only an unrelated esports player named "Slice". The product is found only through the exact name or slicewin.com. — [escharts](https://escharts.com/teams/sfv/slice)
- On a vendor idea board, CourtReserve's "Tournament Manager" request (registration, check-in, score posting, brackets) dates from 2018-08-29. It has 286 votes. Its status went to "Accepted for Future Development" on 2020-07-14 and to "In Progress" on 2026-08-22, with no release date. — [CourtReserve idea board](https://feedback.courtreserve.com/communities/1/topics/4-tournament-manager)

### Inferences

- SportLync is a competitor to JEIGER's social and discovery layer (Meetup/Bumble-like partner finding, groups, events). It is not a tournament benchmark. SliceWin is the closest small-scale analogue to "paid-subscriber organizer tournaments". CourtReserve is the analogue for "club operations plus court booking", where tournaments are a known gap.

### Gaps

- The SportLync "Club Pro" pricing page was not fetched beyond the App Store figures. There is no evidence of any tournament roadmap at SportLync.

## 2. Sports and formats supported

### Takeaway

SliceWin supports 1v1 and 2v2 racket sports (padel, tennis, pickleball, badminton, squash, table tennis, foosball). It offers seven formats, including knockout with groups, Swiss/Mexicano, Americano rotating partners, team tournaments and self-scheduled leagues. It has no double elimination and no sport-specific scoring. CourtReserve covers racket and court clubs (tennis, pickleball, padel and similar). It runs round robins and socials as "events", plus Flex Leagues and Rankings & Ladders. Brackets, pools-to-playoff and elimination are outsourced to the Swish integration (round robins and leagues only) or not supported. SportLync has no competition formats. None of the three covers bowling, volleyball, basketball or golf competition formats, apart from SportLync's social golf and basketball groups.

### Cited Findings

- SliceWin's site describes "the ultimate engine for Tennis, Padel, Table Tennis, Pickleball, Badminton, and any 1v1 or 2v2 activity". The App Store listing adds squash and foosball. — [slicewin.com/tournaments](https://slicewin.com/tournaments); [App Store IN](https://apps.apple.com/in/app/slicewin-tournament-ranking/id6739847140)
- SliceWin's seven formats are Open Play/Americano, Swiss/Mexicano, Round Robin, Group Round Robin, Knockout (optional group stage and placement matches), Team Tournament (Flexible or Round Robin mode) and Flexible. Round Robin, Group Round Robin, Team Tournament and Flexible can also run as a league over a custom period. — [SliceWin FAQ](https://slicewin.com/docs/faq)
- SliceWin's knockout options include a round-robin group stage with group winners plus wildcards, 3rd-place deciders, 5th–8th mini-brackets or a "full classification layout". The bracket size adapts to the number of entries. Double elimination is not mentioned. — [slicewin.com/tournaments](https://slicewin.com/tournaments); [create a tournament](https://slicewin.com/docs/create-a-tournament)
- SliceWin's Swiss/Mexicano matchmaking rule is either "Rank" (pair similar standings) or "Avoid repeats". Americano and Mexicano always run as a single session. — [create a tournament](https://slicewin.com/docs/create-a-tournament)
- SliceWin handles substitutions, walkovers, sit-outs, swaps, mid-tournament additions and late joiners. — [slicewin.com/tournaments](https://slicewin.com/tournaments)
- SliceWin's version history: 1.6.1 added Team tournament and Group Round Robin. 1.6.0 added Team Americano. — [App Store IN](https://apps.apple.com/in/app/slicewin-tournament-ranking/id6739847140)
- CourtReserve events cover one-time or recurring socials, round robins, clinics and drop-ins, plus multi-day camps, team-based events and recurring series. Flex Leagues (plan-based) "automate match schedules and scoring and publish team or individual standings". Rankings & Ladders track progression. Tournaments are not listed. Source article dated 2026-08-19. — [CourtReserve Features at a Glance](http://help.courtreserve.com/en/articles/11795322-courtreserve-features-at-a-glance)
- CourtReserve's team-based registration (2025-07-08) supports doubles tournaments, social partner nights, invite-a-guest mixers and junior-parent events. Teams are limited to 2 players; 4-player teams are planned. — [CourtReserve blog](https://courtreserve.com/team-based-event-registration-courtreserve/)
- The Swish integration (2025-04-25) supports round robins (rotating partner, King of the Court) and leagues (ladders, partner leagues). Swish itself can run tournaments, but "the CourtReserve integration currently covers only round robins and leagues". — [CourtReserve × Swish](https://courtreserve.com/courtreserve-leagues-events-with-swish/)
- In September 2024 CourtReserve said that a round robin manager and partner leagues were prioritised over a Tournament Manager because they need less effort. A community post from 2026-03-10 says the 2025 timeline was missed. — [idea board](https://feedback.courtreserve.com/communities/1/topics/4-tournament-manager)

### Inferences

- SliceWin labels its format "Swiss System (Mexicano)". The owner's draft explicitly warns "Don't confuse Mexicano with Swiss". SliceWin's conflation is a market example of exactly that confusion. JEIGER should model them as separate engines.
- No platform here shows multi-sport rulesets (bowling handicap, golf net, volleyball set quotient). The owner's draft is far more ambitious on sport-specific modelling than these competitors.

### Gaps

- No source showed a CourtReserve native bracket, double elimination or compass/consolation draw. The ZipDo and gitnux roundups claim "bracket generation" and "ladder" support for CourtReserve. These are unsourced and conflict with the idea-board status, so they are treated as unreliable.
- SliceWin's per-sport scoring rules (target score, win by 2, sets, tiebreaks) are not documented. Its docs say only that Elo weights longer matches more.

## 3. Registration (free/paid, member pricing, partners, waitlists, approval, rating gating, capacity, waivers)

### Takeaway

SliceWin offers free or paid registration, auto-accept or approval, a maximum player/team capacity, solo registration for pairing later, and unregistered players created by staff. It has no documented waitlist, divisions or rating gating, and it shows Elo next to names instead. CourtReserve has rich event restrictions, electronic waivers, shareable public registration links without an account, team (2-player) registration with per-player fees and waitlists, and minimum-team auto-cancellation. Its rating sync is via the DUPR and USTA (WTN/NTRP) add-ons.

### Cited Findings

- SliceWin's common settings: Competitive vs Friendly (only Competitive updates Elo), dates, maximum players or teams, free or paid registration, auto-accept or review registration, and solo registration for fixed-team formats. In the lobby, staff track check-in and payment, mark players paid, substitute a teammate, split a pair or remove an entry, and can add players after the event goes live. Only the Owner, Admin and Manager roles can create tournaments. — [create a tournament](https://slicewin.com/docs/create-a-tournament)
- SliceWin players can join without the app. Version 1.6.6 made tournament links open a web page for non-app users. — [App Store IN](https://apps.apple.com/in/app/slicewin-tournament-ranking/id6739847140); [slicewin.com/tournaments](https://slicewin.com/tournaments)
- CourtReserve players can register through a shareable link without a membership or account. All plans include electronic waivers and promo codes. — [Features at a Glance](http://help.courtreserve.com/en/articles/11795322-courtreserve-features-at-a-glance); [pricing](https://courtreserve.com/pricing)
- How CourtReserve team registration works:
  - The registering player names a partner (a member, or a guest entered as text), and each player has their own fee.
  - The partner gets a "Pay now" notice.
  - Admins can allow waitlists and auto-register waitlisted players.
  - Limitations: drop-in registration only (no series registration as a team), no solo entries, only admins can create incomplete teams, and existing events with registrants cannot be converted.
  - Partners are not charged automatically, and if one partner withdraws, the other's registration stays active.
  - Rating restrictions have "limited support for guests".

  — [CourtReserve blog 2025-07-08](https://courtreserve.com/team-based-event-registration-courtreserve/)

- Since January 2026, CourtReserve team-based events auto-cancel when the minimum team registration is not met. — [January 2026 release](https://courtreserve.com/january-2026-product-release/) (via search snippet; page not fetched)
- A Software Advice reviewer praised CourtReserve's "restrictions for events" and the "flexibility and variety of restrictions". — [Software Advice reviews](https://www.softwareadvice.com/scheduling/courtreserve-profile/reviews/) (via search snippet)

### Inferences

- CourtReserve's known partner-withdrawal and auto-charge gaps match the owner's draft scenario "doubles partner declines after payment". That scenario is a real differentiator opportunity.

### Gaps

- No CourtReserve KB article on member vs non-member event pricing was fetched. It is likely supported via membership-based pricing, but this is unverified.
- No source confirms that SliceWin has waitlists, divisions, custom questions or waivers.

## 4. Payments (merchant of record, providers, fees, refunds, offline)

### Takeaway

SliceWin connects the **club's own Stripe** (or Iyzico in Turkey) account. In-app payment pre-authorises the card and charges it only after the tournament starts. A deposit-hold mode exists, and external/cash payment with manual "paid" marking is free. In-app payment and deposits require Pro. CourtReserve integrates Stripe (its "preferred" partner) or SafeSave. Clubs may add a convenience fee of up to 4%, and refunds can go to account credit. Neither vendor states its merchant-of-record arrangement. SportLync processes no payments at all.

### Cited Findings

- SliceWin's payment setup:
  - Clubs paste their Stripe keys under Club settings → Payments, and the webhook is configured automatically.
  - Three modes are available:
    - **External payment:** no Pro needed.
    - **In-app payment:** full pre-authorisation, charged after the tournament starts. Cancelling or refunding before the charge incurs no Stripe fee.
    - **In-app deposit:** a hold released after the start unless the player no-shows or cancels after the free-cancellation window.
  - In-app payment and deposit require Pro.

  — [SliceWin registration fee](https://slicewin.com/docs/collect-registration-fee); [SliceWin FAQ](https://slicewin.com/docs/faq)

- Registration fees arrived in SliceWin versions 1.4.2–1.5.6 (May–July). — [App Store IN](https://apps.apple.com/in/app/slicewin-tournament-ranking/id6739847140)
- CourtReserve supports Stripe ("preferred integrated payment partner") and the SafeSave gateway (API keys). Article dated 2026-10-21. — [Set Up Payment Integration](http://help.courtreserve.com/en/articles/5831288-set-up-payment-integration)
- CourtReserve's convenience fee: up to 4% of the transaction, shown as a separate line, voided if the payment is reverted, and optionally limited to invoices. — [Convenience Fees](https://help.courtreserve.com/en/articles/7172928-convenience-fees) (via search snippet)
- CourtReserve refunds to account credit avoid card processing costs. Clubs can block card refunds from going to credit. — [Refund Scenarios](http://help.courtreserve.com/en/articles/16823294-refund-scenarios) (via search snippet)
- Club policies built on CourtReserve vary. The Club NJ charges 3.5% on card payments and a 3.5% fee on card refunds. Santa Monica Pickleball Club never refunds service fees. — [The Club NJ](https://theclubnj.com/policies/); [SMPC FAQ](https://santamonicapickleballclub.org/faq-court-reserve)
- A third party (Reserving.ai, October 2026) cites about 2.9% + $0.30 on CourtReserve's preferred processor. This is secondary and unverified. — [Reserving.ai](https://reserving.ai/blog/courtreserve-pricing)
- CourtReserve pricing says every plan includes integrated payments, POS, batch billing and invoicing, and packages. — [pricing](https://courtreserve.com/pricing)
- SportLync: "does not process member payments". — [SportLync blog](https://sportlync.com/blog/sportlync-vs-teamsnap)

### Inferences

- The SliceWin pre-authorisation model conflicts with the owner's draft rule "Authorizations expire in days — don't hold uncaptured for far-future events". From general knowledge, Stripe's standard card authorisations expire after about 7 days. This is unverified here. SliceWin's approach probably works only for events within that window, or it silently fails on later ones. JEIGER should avoid copying it for events registered weeks ahead.
- Both vendors let the club's own Stripe account act as the seller (a direct-account pattern). This is consistent with the draft's "receipts naming actual seller".

### Gaps

- Neither vendor documents payout timing, merchant of record, chargeback handling or a platform take-rate. There is no evidence that SliceWin charges a per-transaction fee on top of Stripe.

## 5. Organizer monetization: subscription tiers and what they unlock

### Takeaway

CourtReserve's current tiers are **Launch $199/mo ($159 annual), Advance $369/mo ($329), Momentum $549/mo ($499)**. These replace the older Start $99, Grow $199, Scale $499 and Enterprise $549 plans, and legacy clubs from before 2024-06-01 may differ. All plans include events and programming with team registration. **Flex Leagues start at Advance.** DUPR and USTA Connect are $25/mo add-ons. SliceWin has a single Pro tier (₹699/mo, ₹5,900/yr in India) that unlocks in-app payments. SportLync charges Silver $2.99, Gold $9.99 and Club Pro $29.95/mo ($19.95 for the first 6 months) for organizer events and RSVPs, rosters and push announcements.

### Cited Findings

- CourtReserve's pricing page:
  - Launch: court booking and lessons, events and programming, memberships, reporting, public booking, payments, and Pulse IQ insights.
  - Advance adds API access, a stringing module, Flex Leagues, select integrations and AI features.
  - Momentum adds branded domains, a branded app and all integrations.
  - All plans include unlimited players and staff, events including team-based registration, player matchmaking, email marketing, push and text alerts, e-waivers, POS and promo codes.
  - Add-ons at $25/mo: DUPR, WPR, USTA Connect (WTN/NTRP), access control and others.

  — [CourtReserve pricing](https://courtreserve.com/pricing)

- The older CourtReserve tiers were Start $99, Grow $199, Scale $499 and Enterprise $549. The update page says that pricing may not apply to clubs that joined before 2024-06-01. — [Pricing update](https://courtreserve.com/pricing-update/) (via search snippet)
- The Swish integration was about a $25 add-on on Start and Grow and was included on Scale and Enterprise (April 2025). Legacy-pricing clubs had to move to a tiered plan. Swish's own Pro Club tiers cost about $125 or $85 depending on tournament use. — [CourtReserve × Swish](https://courtreserve.com/courtreserve-leagues-events-with-swish/)
- A search summary claimed "Flex Leagues ... $99/month". The fetched pricing page instead places Flex Leagues in the Advance tier, so this claim is unverified and conflicting. — [pricing](https://courtreserve.com/pricing)
- SliceWin Pro costs ₹699/month or ₹5,900/year. Pro is required for in-app payment and deposit. — [App Store IN](https://apps.apple.com/in/app/slicewin-tournament-ranking/id6739847140); [FAQ](https://slicewin.com/docs/faq)
- SportLync tiers: Silver $2.99/mo, Gold $9.99/mo, and Club Pro $29.95/mo ($19.95 for the first 6 months) with unlimited events and RSVPs, roster and attendance, and push announcements. — [App Store](https://apps.apple.com/us/app/sportlync-find-sport-partners/id1618788903)

### Inferences

- No vendor charges per tournament. Monetization is a flat SaaS subscription, with payments as a paid-tier unlock (SliceWin) or with fees passed to players via convenience fees (CourtReserve). The owner's "paid-subscriber organizer" model fits this pattern. The draft's "EventCompletionGrant" (finishing events after a subscription lapses) has no visible counterpart at these vendors.

### Gaps

- SliceWin's USD/EUR Pro prices and the exact Pro feature list beyond payments were not found.

## 6. Operations: draws, scheduling, court integration, check-in, scoring, standings, notifications, TV, ratings

### Takeaway

SliceWin generates rounds onto a set number of courts for single-day sessions, and players report scores for opponent or admin validation. It uses its own Elo (separate singles and doubles ratings), with WhatsApp sharing. It does not tie into its own court-booking sheet for tournaments, as far as the docs show. CourtReserve is strong on the operations shell: court sheet, kiosk/QR self check-in, SMS/push/email, and reports. It relies on Swish for matchups, court assignment, live scores, leaderboards and DUPR submission, through a **one-way** sync.

### Cited Findings

- SliceWin's "Number of courts" setting is asked only for single-day sessions in formats that generate rounds on courts. It is not asked for knockout, flexible or league events. Tapping "Start" generates the first matches. — [create a tournament](https://slicewin.com/docs/create-a-tournament)
- SliceWin scoring and ratings:
  - Results stay pending until an opponent or community admin validates them. Managers, Admins and Owners report without validation.
  - Notifications use an in-app icon and a pop-up for pending validations.
  - Elo is kept separately for singles and doubles. Americano and Mexicano matches count half. Longer matches and bigger margins count more. The default rating is 1,000, and ratings cannot be set manually except as a club starting level.
  - Admins can exclude a tournament from the community ranking.

  — [SliceWin FAQ](https://slicewin.com/docs/faq)

- SliceWin shares bracket and leaderboard to WhatsApp (1.6.1) and supports cross-club Elo (1.6.2). It added data export and court booking in 1.4–1.5. — [App Store IN](https://apps.apple.com/in/app/slicewin-tournament-ranking/id6739847140)
- SliceWin does not mention DUPR. — [slicewin.com/tournaments](https://slicewin.com/tournaments)
- CourtReserve operations:
  - Kiosk Mode and self check-in (QR, access control), and Smart Entry via RemoteLock or Brivo.
  - SMS and push alerts, email campaigns and reminders.
  - Attendance and financial reports with exports.
  - DUPR integration for rating sync.
  - No TV display is mentioned.

  — [Features at a Glance](http://help.courtreserve.com/en/articles/11795322-courtreserve-features-at-a-glance)

- The Swish integration with CourtReserve:
  - A "Sync to Swish" button on an event date pushes registrants.
  - Swish generates matchups, assigns courts and tracks live scores and leaderboards.
  - DUPR IDs carry over, and results post to DUPR after a game. Games can be marked DUPR or non-DUPR.
  - The sync is one-way, so CourtReserve edits need a resync.
  - Partner syncs created doubled teams that needed manual edits (as of April 2025).

  — [CourtReserve × Swish](https://courtreserve.com/courtreserve-leagues-events-with-swish/)

- Pickleheads also offers a CourtReserve integration for round robins and leagues. — [Pickleheads blog](https://www.pickleheads.com/blog/pickleheads-courtreserve-integration-launch) (via search snippet; not fetched)

### Inferences

- In CourtReserve, the event itself reserves the courts on the club sheet, while the external tool assigns matches to those courts. This loosely mirrors the owner's draft rule that "tournament sub-assignments consume the reserved block", but without atomic linkage, because the sync is one-way.

### Gaps

- No vendor documented a TV/display mode, dispute workflow, tiebreak configuration, seeding controls or audit log. CourtReserve's Flex League scoring and standings details were not fetched.

## 7. Admin controls (scoring rules, templates, duplication, roles, reports, audit)

### Takeaway

SliceWin has five roles (Guest, Member, Manager, Admin, Owner) and configurable ranking methods per format, but no documented templates or event duplication. CourtReserve has unlimited staff with role permissions (instructor, admin, front desk), admin overrides on team events, recurring events and series, and financial and attendance exports.

### Cited Findings

- SliceWin roles: Guest (plays, not ranked), Member (ranked, the default), Manager (manages tournaments and reports for others), Admin (profile claims and settings) and Owner (full control). Ranking methods are matches won or total points. Flexible Open Play adds win percentage, Elo difference or a tournament-only Elo. — [SliceWin FAQ](https://slicewin.com/docs/faq); [create a tournament](https://slicewin.com/docs/create-a-tournament)
- CourtReserve: staff roles and permissions for instructors, admins and front desk, with unlimited staff accounts; real-time KPIs; financial exports. — [Features at a Glance](http://help.courtreserve.com/en/articles/11795322-courtreserve-features-at-a-glance)
- CourtReserve admins can register one or both partners, override restrictions, manage payments in the Transactions tab and control confirmation emails. — [team registration](https://courtreserve.com/team-based-event-registration-courtreserve/)

### Gaps

- No evidence was found for event templates or duplication, or for an audit log, at either vendor. This is absence of evidence, not evidence of absence.

## 8. Limitations and complaints

### Takeaway

The biggest documented CourtReserve complaint is the long-missing native tournament manager (asked for since 2018). Users there also call Swish costly and say it doesn't fit their needs. Review-site ratings are high (4.7 from 53 on Capterra and Software Advice), and no substantive negatives were surfaced. SliceWin has too few reviews to judge. SportLync complaints concern app reliability and its thin user base.

### Cited Findings

- On the CourtReserve idea board, users repeatedly ask for a release date. Swish integration is described as costly and not meeting their needs. — [idea board](https://feedback.courtreserve.com/communities/1/topics/4-tournament-manager)
- CourtReserve's own listed limitations of team registration: 2-player cap, drop-in only, no solos, partner not auto-charged, and partner withdrawal leaves the other registration active. — [team registration](https://courtreserve.com/team-based-event-registration-courtreserve/)
- CourtReserve is rated 4.7 from 53 reviews on Capterra and Software Advice. G2 shows 4.5 from 1 review. — [Software Advice](https://www.softwareadvice.com/scheduling/courtreserve-profile/reviews/); [G2](https://www.g2.com/products/courtreserve/reviews) (via search snippets; Capterra itself returned 403)
- SliceWin's only written review asks how to track players who are not on the app. The developer replied that staff can create unregistered players. — [App Store IN](https://apps.apple.com/in/app/slicewin-tournament-ranking/id6739847140)
- SportLync reviews from 2024 complain that preferences reset, that there are few users outside some markets, and that offline login fails. — [App Store](https://apps.apple.com/us/app/sportlync-find-sport-partners/id1618788903)

### Gaps

- No Reddit threads were found, and Capterra's review text could not be fetched (403).

## 9. How these findings compare with the owner's initial draft (00_user_initial_draft.md)

### Takeaway

The draft makes almost no vendor-specific claims. It is a design spec. Where it overlaps with these vendors, it is broadly confirmed and is more ambitious than all three. Three points stand out:

- The Swiss/Mexicano warning is validated by SliceWin's conflation of the two.
- The authorisation-expiry warning contradicts SliceWin's pre-auth-until-start model.
- The partner-withdrawal and incomplete-pair-payment scenarios target real CourtReserve gaps.

### Cited Findings

- The draft's "rotating-partner social as distinct format" matches what the market treats as a first-class format: SliceWin's Americano, and Swish's rotating partner and King of the Court. — [SliceWin](https://slicewin.com/tournaments); [Swish integration](https://courtreserve.com/courtreserve-leagues-events-with-swish/)
- The draft's "DUPR submission when authorized/eligible" matches Swish's per-game DUPR/non-DUPR toggle and CourtReserve's $25 DUPR add-on. — [Swish integration](https://courtreserve.com/courtreserve-leagues-events-with-swish/); [pricing](https://courtreserve.com/pricing)
- The draft's "venue inventory plus tournament blocks" goal is not implemented natively by CourtReserve, whose tournament manager is still "In Progress" as of 2026-08-22. — [idea board](https://feedback.courtreserve.com/communities/1/topics/4-tournament-manager)

### Inferences

- A JEIGER feature that combines court booking, native brackets and pools, paid partner registration and live scoring with ratings would fill the exact gap CourtReserve clubs have voted on since 2018.
- The draft's bowling, golf, volleyball and basketball engines have no counterpart at these three vendors. Benchmarks for those sports must come from other platforms (for example Golf Genius, which the draft names).

### Gaps

- The draft's citations [26–44] have no source list, so they could not be cross-checked.
