# Racquet-sport tournaments (pickleball, tennis, table tennis): platform patterns and governing-body rules a configurable engine must support

Researched 2026-11-25. Rule versions are flagged inline. Primary documents read in full text: **USA Pickleball 2026 Rulebook Change Document** (published 2025-12-17, edited 2026-01-30, as hosted by Pickleball Canada); **USTA Friend at Court 2025 edition** (the 2026 edition was not obtainable as text, so these notes cite 2025); **ITTF Statutes 2026, Chapter 3** (as hosted by HKTTA). Everything else comes from vendor help pages or search summaries and is labelled as such.

## Pickleball: platforms, formats, scoring, DUPR and USA Pickleball sanctioning

### Takeaway

The 2026 USA Pickleball rules make rally scoring a TD-selectable _provisional_ option, with game lengths 11/15/21 (7 for weather), best of 1/3/5, and no "freeze" (receivers can now win game point). It is banned in double-elimination doubles, Golden Ticket events and Nationals. Side-out stays the default. DUPR accepts results only from authorised submitters (TD, admin or match owner, plus club permission for club matches), with per-game scores and an explicit `SIDEOUT`/`RALLY` type. Forfeits are either marked (API partners) or omitted (direct club upload), and results are due within 48 h. Pickleball.com/PT now charges players $5 + 7.99% per checkout (from 2026-08-03) plus a $25 organizer setup fee.

### Cited Findings

**USA Pickleball 2026 rules (change document, published 2025-12-17, edited 2026-01-30)**

- 2026 Rule 14.A.2: "A point is scored by the singles player or doubles team that wins each rally." This replaces 2025 Rule 4.F.1, under which the game point could be scored only when serving (the "freeze"). — [USAP 2026 Rulebook Change Document (Pickleball Canada copy)](https://pickleballcanada.org/wp-content/uploads/2026/04/2026-Rulebook-Change-Document-EN.pdf)
- 2026 Rule 15.C.2 (Provisional): the TD may use rally scoring **except** in double-elimination doubles events, all 2026 USAP Golden Ticket events, and 2026 USAP National Championship events. Options: (a) one game to 11, 15 or 21; (b) best 2-of-3 to 11, 15 or 21; (c) best 3-of-5 to 11, 15 or 21; (d) for inclement weather, the TD may approve games to 7 with an end change at 4 (single-game match or the deciding game). USAP will decide in 2027 whether to extend the provisional period, make rally scoring permanent, or drop it. — [same](https://pickleballcanada.org/wp-content/uploads/2026/04/2026-Rulebook-Change-Document-EN.pdf)
- The rulebook was **renumbered** for 2026: 2025 Rule 12 (tournament policies) material now sits in Rule 15.x, and the forfeit material is cross-referenced as 13.C.2.a / 8.J. An engine should store the rule _text and version_, not just rule numbers. — [same](https://pickleballcanada.org/wp-content/uploads/2026/04/2026-Rulebook-Change-Document-EN.pdf)
- 2026 Rule 15.B.4.a: if a player or team withdraws, retires or is forfeited from a round robin, their match results do **not** count toward that event's standings, and they cannot enter any elimination playoff or medal match for that event. Those results **do** still count toward ratings. This was an editorial change from 2025 Rule 12.C.4.a. — [same](https://pickleballcanada.org/wp-content/uploads/2026/04/2026-Rulebook-Change-Document-EN.pdf)
- The 2026 change was justified by player and spectator polling (USAP, APP and other events) and third-party research on rally-scoring matches. — [same](https://pickleballcanada.org/wp-content/uploads/2026/04/2026-Rulebook-Change-Document-EN.pdf)
- Other 2026 changes (effective 2026-01-01) include pre-match penalties, ejection for violence, prompt "out" calls, the net-post exception, and a new adaptive/wheelchair section with a declared two-bounce allowance in adaptive standing and hybrid mixed-ability doubles. — [Selkirk summary](https://www.selkirk.com/blogs/pickleball-education/2026-usa-pickleball-rulebook-changes-key-updates-for-the-new-year)
- Under 2025 rules (pre-renumbering): tournament games go to 11, 15 or 21 and must be won by 2, and the recommended format is best 2-of-3 to 11. Timeouts are 2 per game for 11- or 15-point games and 3 for 21-point games. A continuous medical timeout may not exceed 15 minutes. There are 2 minutes between games. — [PlayPickleball, 2025 Section 12](https://www.playpickleball.com/2025-usa-pickleball-rules-section-12-sanctioned-tournament-policies); [2025 Section 10](https://playpickleball.com/2025-usa-pickleball-rules-section-10-time-out-rules) (secondary summaries)
- An older USAP page still describes the server-only game point. Stale official pages exist. — [USA Pickleball scoring page](https://usapickleball.org/?p=17818)

**DUPR**

- RaaS match upload: only tournament directors, admins or designated match owners may submit, and every player needs the `BASIC_L1` entitlement. Club matches require club-specific permission. Payload fields: `identifier` (your unique ID; duplicates are rejected), `location`, `matchDate` (yyyy-MM-dd), `teamA`/`teamB` with player DUPR IDs and `game1`…`game5` scores (omit games not played), `format` SINGLES|DOUBLES, `event` and `bracket` (display-only), `matchType` SIDEOUT|RALLY, `clubId`, `matchSource` CLUB, `extras`. The response returns a `matchCode` that must be stored for update and delete. Bulk uploads take up to 100 matches per request. UAT and production endpoints are separate. — [DUPR RaaS: Match Upload & Management](https://dupr.gitbook.io/dupr-raas/integration-checklist/match-upload-and-management)
- DUPR Verified Event Policy (dated 2025-09-08):
  - Participants must be DUPR+ members with a verified phone number and must register in the bracket matching their current DUPR rating.
  - Every completed match must be reported, in chronological order of play, within **48 h** of the event's end.
  - Withdrawals, retirements and forfeits must be **marked** when an API partner submits them, and **omitted** when uploading via a DUPR digital club.
  - Organizers correct their own data, and DUPR will not change results without the organizer's permission.
  - Organizers who also play must appoint an independent official for their divisions.
  - Penalty for falsified or negligent reporting: loss of Verified hosting.
    — [DUPR Verified Event Policy](https://www.dupr.com/post/dupr-verified-event-policy)
- Third-party integrators (Reclub, CourtReserve, PodPlay, Wingfield) gate DUPR submission on the club being connected to DUPR and the submitter being a Director or Organizer of that club. — [Reclub help](https://help.reclub.co/hc/reclub-help/articles/1765844898-why-can-t-i-submit-matches-to-dupr-when-my-club-is-already-connected-to-dupr); [CourtReserve](https://intercom.help/courtreserve/en/articles/8955787-adding-league-match-information-into-dupr)
- Rating locking is set per event by the TD, not by one platform rule. Examples on PickleballTournaments: "DUPR rating at the time of registration"; the rating locks once the player joins the team, signs the waiver and pays; the rating locks per event on payment; and players whose rating rose are moved up when registration closes. TDs can also set a maximum allowed rating per bracket (anti-sandbagging). — [PT event "Ratings Locked" policy](https://pickleballtournaments.com/tournaments/44c85378-ddf7-4f39-a6ab-12ce371509fa); [DUPR × PT/Brackets FAQ](https://www.dupr.com/post/pickleball-tournaments-and-pickleball-brackets-integration-with-dupr---faqs) (search summary)
- DUPR Reset: for players registering on or after 2026-03-16, the "original rating" is the rating as of end of day on the registration date. — [DUPR Rating Reset](https://www.dupr.com/post/dupr-rating-reset-how-reset-periods-work) (search summary)

**Pickleball.com / PickleballTournaments (PT) / PickleballBrackets fees**

- $25 one-time organizer setup fee (non-refundable; the listing is deleted if unpaid within 5 business days).
- Amateur player service fee: **$5 + 7.99% of total checkout**, for tournaments opening on or after **2026-08-03**. Legacy plan: $5 per event, capped at $10 per player.
- Pro fee: $25 per event with no cap, applied to pro brackets with $10k+ in prize money.
- Escrow, when Stripe can't be used: $5 per registration billed to the organizer.
- Texting: $0.35 per US player, organizer-only.
- Ad-only listing: $500.
- Fees not collected at checkout (manual adds, 100% discounts, partial discounts, texting) are charged to the organizer's card at event end.
- Players pay through the **organizer's connected Stripe** with the service fee added at checkout.
  — [PT Tournament Pricing doc](https://pickleball.com/docs/en/72000615191-tournament-pricing)
- Older PT docs conflict: escrow at $2 vs $5, texting at $0.25 vs $0.35. Treat the current doc as authoritative. — [PT pricing overview](https://pickleballtournaments.com/pricing); [legacy services page](https://history.pickleballtournaments.com:443/services.pl)
- Comparators: R2 Sports charges $30 per-event setup plus $1 per registration; PlayMatrix starts at $6 per event. — [R2 Sports pricing](https://www.r2sports.com/site/r2pricing.asp); [Capterra PlayMatrix](https://www.capterra.com/p/10042764/PlayMatrix/)

### Inferences

- Validating the draft's pickleball list:
  - **Confirmed:** the fields side-out/rally, target score, win margin, games per match, rating ID/source/date, and partner identity.
  - **Missing:** a per-format allow-list from the sanctioning body (rally scoring is barred in double-elim doubles, Golden Ticket and Nationals), weather-shortened games to 7, timeouts tied to game length, and the 15.B.4.a rule that removes a withdrawn team's RR results from standings while keeping them rated.
  - **"Cap":** I found no rule supporting a point cap in USAP sanctioned play (win by 2 is mandatory). Keep "cap" only for unsanctioned or social play.
  - **"Never submit a bye/invented walkover as a rated match":** consistent with DUPR policy, but refine it. Via API, forfeits and retirements must be _flagged_, not silently dropped. Via direct club upload they are omitted. Byes are never matches.
- Store a per-entrant `rating_snapshot {source, value, as_of, lock_trigger}`, where `lock_trigger` is one of registration | payment | team-join | registration-close-with-move-up, set from admin config.
- The DUPR submission job must persist `matchCode`, be idempotent on `identifier`, batch at 100 or fewer, and run within 48 h of the event's end.

### Gaps

- No official USAP 2026 rulebook full text was read (only the change document). I could not confirm 2026 numbering for timeouts, end changes or the forfeit timing (10/15 min). A 2021 alternate rulebook says a game is forfeited at 10 min and the match at 15 min, which is unverified for 2026.
- The DUPR API onboarding path (partner approval, client keys, fees) and any guidance on byes were not found in public docs.
- Playtime Scheduling and Swish feature sets and pricing were not researched (budget).
- PickleballBrackets format list: the setup doc returned 404. Formats (RR, pool → playoff, double elim, consolation) are not verified from a primary doc.

## Tennis: draw types, seeding and byes, scoring formats, result codes, ratings submission

### Takeaway

USTA regulations (Friend at Court 2025) give an engine an exact spec. They define:

- **Seeds:** a power of two, at most 1:3 of entrants, with fixed lines for seeds 1–2 and lot-drawn lines for the rest.
- **Byes:** placed on even lines in the top half and odd lines in the bottom half, going to seeds first.
- **Draw types:** single elimination, First Match Consolation, Feed-In Championship, sign-up consolation, round robin and compass.
- **Scoring:** 7-point set tiebreak mandatory in sanctioned sets; 10-point match tiebreak, no-ad, short sets and pro sets are all optional but must be announced.
- **Result codes:** a coded taxonomy (Wd/Wo/Def with reasons).
- **Rest:** minimum rest by division and format, including a 2-hour Recovery Rule.
- **Round robin:** a nine-step tiebreak with re-application of head-to-head.

UTR and WTN ratings flow from verified providers (UTR) and national federations (WTN), not from arbitrary apps.

### Cited Findings

- **Scoring (FAC 2025, USTA Reg. I.E):**
  - Default is best of three tiebreak sets. Other formats are allowed and still count for rankings unless prohibited.
  - The 7-point set tiebreak (first to 7, win by 2) is **mandatory** in all sets of sanctioned tournaments except pro sets.
  - The 10-point match tiebreak in lieu of the deciding set must be announced on the entry form and is recorded as 1-0(x) or in [brackets].
  - The Coman tiebreak procedure (ends change after the first point, then every 4) is optional.
  - A set tiebreak is recorded as 7-6(x), where x is the loser's points.
  - No-Ad must be announced before play.
  - Short sets are recorded e.g. 4-2, 5-3, 5-4(x).
  - A pro set is 8 games, win by 2, with a 7-point tiebreak at 8-all (score 9-8(x)) or a 10-point tiebreak if announced.
    — [USTA Friend at Court 2025](https://education.delaware.gov/diaa/wp-content/uploads/sites/2/2025/03/2025-friend-at-court.pdf)
- **Draw formats (FAC 2025, Reg. II.B.3):** regulations define procedures for single elimination, First Match Consolation, voluntary Sign-Up Consolation, Feed-In Championship, round robin and compass draws. Any other format requires the committee to post its procedures before play. — [FAC 2025](https://education.delaware.gov/diaa/wp-content/uploads/sites/2/2025/03/2025-friend-at-court.pdf)
- **Seeding (FAC 2025, Reg. II.A and II.B):**
  - Seeding is not required. The number of seeds is a power of two with at most 1 seed per 3 players, though any draw may have 1–2 seeds. Example: a 24 draw has 4 or 8 seeds, a 23 draw at most 4. The ITF caps seeds at 16.
  - Seeds 1 and 2 go on the top and bottom lines. The others are drawn by lot into fixed line sets, balanced by halves and quarters (Table 6). In a 32 draw: seeds 3/4 go to line 9 or 24, and seeds 5–8 to lines 5, 13, 20 and 28. In a 64 draw: seeds 3/4 go to line 17 or 48, seeds 5–8 to lines 9, 25, 40 and 56, and seeds 9–16 to lines 5, 13, 21, 29, 36, 44, 52 and 60.
  - Two seeding methods are allowed: Computerized List (rankings or ratings) or All Factors. The method and criteria must be published.
  - Seeds may be grouped (e.g. 5–8 as a group).
  - Block seeding is permitted unless prohibited.
    — [FAC 2025](https://education.delaware.gov/diaa/wp-content/uploads/sites/2/2025/03/2025-friend-at-court.pdf)
- **Byes (FAC 2025, Reg. II.B.4.c–d):**
  - Byes fill the draw to a power of two. Byes in the top half go on even lines and byes in the bottom half on odd lines.
  - Byes go to seeds in descending order. With group seeds, a lot decides which group seeds get the remaining byes.
  - Excess byes go opposite the positions extra seeds would hold at a 1:4 seeding ratio.
  - Any remaining byes are spread evenly by quarters and halves.
    — [FAC 2025](https://education.delaware.gov/diaa/wp-content/uploads/sites/2/2025/03/2025-friend-at-court.pdf)
- **Consolation (FAC 2025, Reg. II.B.5):**
  - In a First Match Consolation, the loser takes the same line in the consolation draw. A player who wins by default and then loses in round 2 enters as if they had a bye.
  - In a Feed-In Championship (through the quarterfinals), first-round losers are paired and later-round losers are fed in.
  - Consolations use the same conditions as the main draw, without seeding.
    — [FAC 2025](https://education.delaware.gov/diaa/wp-content/uploads/sites/2/2025/03/2025-friend-at-court.pdf)
- **Round robin order of finish (FAC 2025, Reg. II.B.6):**
  - Most match wins. A two-way tie is decided by head-to-head.
  - For three or more tied, apply in order, breaking as many ties as possible at each step:
    1. Head-to-head among the tied players.
    2. Percentage of sets won, across all sets in the RR.
    3. Head-to-head.
    4. Percentage of games won, across all games in the RR.
    5. Head-to-head.
    6. Percentage of sets won among the tied group.
    7. Head-to-head.
    8. Percentage of games won among the tied group.
    9. Head-to-head.
  - If still tied, a random draw decides.
  - A match tiebreak counts as one set and one game.
  - A withdrawal, walkover, retirement or default credits the opponent with a win. Only _completed_ sets and games count.
  - A player defaulted for anything other than lateness cannot win the RR. A player who is defaulted, retires or gives a walkover ranks below anyone with an identical record.
    — [FAC 2025](https://education.delaware.gov/diaa/wp-content/uploads/sites/2/2025/03/2025-friend-at-court.pdf)
- **Result taxonomy (FAC 2025, Table 10):**
  - Withdrawal (Wd) happens only before or during warm-up for the first match, with reasons [inj]/[ill]/[pc]/[admin] and Wd/Wd for a double withdrawal.
  - Walkover (Wo) carries reasons [inj]/[ill]/[pc]/[tae] and Wo/Wo.
  - Default (Def) carries reasons [dq]/[cond]/[refsl]/[ad]/[ns]/[late]/[med]/[pps]. "Score + Def" applies when a match was in progress, and Def/Def is a double default.
  - Retirement means unable to continue.
  - A player who skips the first main-draw match but is allowed into the consolation is recorded as a walkover.
    — [FAC 2025](https://education.delaware.gov/diaa/wp-content/uploads/sites/2/2025/03/2025-friend-at-court.pdf)
- **Minimum rest (FAC 2025, Table 11):**
  - Rest varies by division and format, typically 30–90 minutes. No-ad scoring does not change it.
  - Players in two divisions get at least 30 minutes between matches.
  - Recovery Rule: 2 hours after a best-of-3 full-set singles match when the next match is singles.
  - The format of the _preceding_ match governs the rest period.
  - Net Generation formats allow about 15 minutes.
  - The referee schedules matches, posts the schedule and changes it only for compelling reasons, with prompt notice (Reg. II.D).
    — [FAC 2025](https://education.delaware.gov/diaa/wp-content/uploads/sites/2/2025/03/2025-friend-at-court.pdf)
- **2026 sectional rules** add their own formats, which shows that formats are configured per sanctioning body. Examples: New England 2026 adult doubles uses 8-game no-ad sets with a tiebreak at 8-8, and a 10-point match tiebreak in lieu of the third set. — [USTA New England 2026 adult regs](https://www.usta.com/content/dam/usta/sections/new-england/documents/2026/adult_tournaments/newenglandadulttournamentregulations2026.pdf) (search summary)
- **Fast4** (LTA, 2021 rules; Tennis Australia): first to 4 games, no-ad with the receiver choosing the side at deuce, and a tiebreak at 3-3 (the older TA version: to 5 points), no lets. — [LTA Fast4 rules Jan 2021](https://www.lta.org.uk/4ac670/siteassets/about-lta/file/fast4-scoring-format-rules-january-2021.pdf); [Tennis Australia FAST4 rules](https://www.tennis.com.au/wa/files/2015/10/FAST4-TENNIS-RULES.pdf) (search summary; the versions differ)
- **UTR:**
  - Only results from verified third-party providers and TDs count toward a Verified UTR. Providers apply when they create their first Verified Event.
  - A Verified event needs at least 4 players and at least one organizer on site.
  - UTR's share of event fees is set by contract and varies by club type. Non-"Power" players pay a per-player verified fee (example: $12), which Power subscribers do not pay.
    — [UTR Verified Event Policy](https://utrsports.net/pages/verified); [UTR Stripe fee breakdown](https://support.universaltennis.com/support/solutions/articles/9000235645-stripe-breakdown-of-fees); [UTR Verified events blog](https://www.utrsports.net/blogs/news/utr-verified-events-play-tennis-tournaments-save-money) (search summaries)
- **WTN:**
  - The ITF WTN in the US is computed from USTA-provided match data, and TDs see WTN in Serve Tennis for seeding and flighting.
  - A verified WTN means 70%+ confidence and is used for ITF World Tennis Tour acceptance.
    — [USTA WTN page](https://www.usta.com/en/home/coach-organize/tennis-tool-center/run-usta-programs/national/itf-world-tennis-number.html); [ITF WTN acceptance](https://www.itftennis.com/en/news-and-media/articles/itf-world-tennis-number-to-become-one-of-itf-world-tennis-tour-singles-acceptance-criteria/)
- UTR's tournament tooling supports compass draws, among others. — [UTR support: Creating Draws: Compass Draw](https://support.universaltennis.com/support/solutions/articles/9000235724-creating-draws-compass-draw)

### Inferences

- Validating the draft's tennis list:
  - **Confirmed and extended:** set tiebreak trigger and target, match tiebreak, ad/no-ad, short sets, walkovers, retirements and seeded byes.
  - **Add:** pro sets, the Coman tiebreak flag, block seeding, seeding groups, the published seeding method, Table-6 line maps, bye parity rules, the coded result taxonomy with reasons, rest matrices by division × format, the Recovery Rule, and "preceding match format governs rest."
  - **"Freeze rating/seed snapshots":** matches USTA's requirement to publish the seeding method and criteria. Store both the criteria and the snapshot.
  - **Round-robin tiebreak:** tennis uses _all-RR percentages before subgroup percentages_, with head-to-head re-applied between steps. This differs from the ITTF tied-subgroup-only method, so the tiebreak builder must allow each step to be scoped as `all_matches` or `tied_subgroup` and to recurse into head-to-head.
- Score storage needs `{sets:[{games_a, games_b, tb_loser_points?}], match_tb?, outcome: completed|ret|wo|def|wd, reason_code}`.

### Gaps

- The 2026 Friend at Court full text was not obtained; FAC 2025 was used. The 2026 changes are unknown.
- Not-before times: the FAC excerpt read covers scheduling duties (Reg. II.D) but no explicit "not before" rule text.
- Tournamentsoftware.com (Visual Reality) and Tournament Planner: no vendor pages were retrieved, so draw types, licensing and pricing are unknown. USTA TennisLink, ServeIT and Tournament Desk/Matchplay pricing were also not found.
- WTN result-submission mechanics for non-federation apps were not found. It appears to be federation-fed only.

## Table tennis: ITTF/WTT rules, team systems, group ranking, US platforms

### Takeaway

The ITTF Statutes 2026 rank groups on 2/1/0 match points (win / played loss / unplayed loss). Ties are broken **only among tied players**: match points, then individual-match ratio (team events), then game ratio, then point ratio. Whenever someone is separated the calculation **restarts** without them, and a lot decides any remaining tie. Five team systems are codified, and a team match ends once a majority is clinched. The US ecosystem (Omnipong entries, USATT $3/player rating fee, RatingsCentral via Zermelo) is fragmented.

### Cited Findings

- **ITTF Statutes 2026 §3.7.5:**
  - Match points are 2 for a win, 1 for a loss in a played match, and 0 for a loss in an unplayed or unfinished match. A player defaulted after a match is recorded as having lost an unplayed match.
  - Ties are resolved only by results between the tied players: successively match points, then win/loss ratios of individual matches (team events), then games, then points.
  - If some members are separated at any step, their matches are excluded and the calculation repeats for the rest.
  - A lot decides if the tie is still unresolved.
  - Scheduling rule: if 1 qualifies, the group's final match is between seeds 1 and 2; if 2 qualify, between 2 and 3, and so on.
    — [ITTF Statutes 2026 Ch. 3 (HKTTA copy)](https://www.hktta.org.hk/referee/application/2026_Statutes_Chapter3.pdf)
- **ITTF Statutes 2026 §3.7.6 team systems:**
  - Best of 5, New Swaythling (3 players): A–X, B–Y, C–Z, A–Y, B–X.
  - Best of 5, Corbillon (2–4 players): A–X, B–Y, doubles, A–Y, B–X. In Para events the doubles may be played last.
  - Best of 5 with 1 doubles and 4 singles (3 players, each in at most 2 matches): doubles B&C v Y&Z, then A–X, C–Z, A–Y, B–X. This is commonly called the "Olympic" format, but the Statutes don't name it so (see Gaps).
  - Best of 7 with 6 singles and 1 doubles (3–5 players): A–X, B–Y, C–Z, doubles, A–Y, C–X, B–Z.
  - Best of 9 singles (3 players): A–X, B–Y, C–Z, B–X, A–Z, C–Y, B–Z, C–X, A–Y.
    — [same](https://www.hktta.org.hk/referee/application/2026_Statutes_Chapter3.pdf)
- **§3.7.7 team procedure:** a lot decides who chooses ABC or XYZ. Captains name players by letter. Doubles pairs may be named at the end of the preceding singles. "A team match shall end when one team has won a majority of the possible individual matches" (stop-on-clinch). The prospectus must name the team system chosen (§3.7.4). — [same](https://www.hktta.org.hk/referee/application/2026_Statutes_Chapter3.pdf)
- **§3.7.4:** individual events proper are knockout, while team events and qualifying rounds may be knockout or groups. Recommended youth age bands are U21/U19/U17/U15/U13/U11, with ages taken as of 31 Dec before the competition year. — [same](https://www.hktta.org.hk/referee/application/2026_Statutes_Chapter3.pdf)
- **§3.4.3–3.4.4 timing:**
  - 2 minutes of practice on the match table.
  - Up to 1 minute between games, and towel breaks every 6 points.
  - One 1-minute timeout per player or pair per match (requested by the captain in team events).
  - No interval between team-match rubbers, except up to 5 minutes for a player in successive matches.
  - Accident suspension of at most 10 minutes.
    — [same](https://www.hktta.org.hk/referee/application/2026_Statutes_Chapter3.pdf)
- **The umpire introduces the expedite system** (§3.3.2.3.8), and a stroke counter is used.
  - Commonly stated trigger: 10 minutes of play in a game, unless at least 18 points have been scored (formerly 9-all), or earlier if both sides request it.
  - Under expedite, service alternates every point, and the receiver wins the point after 13 good returns.
    — [ITTF Statutes 2026 Ch. 3](https://www.hktta.org.hk/referee/application/2026_Statutes_Chapter3.pdf); [allabouttabletennis expedite](https://www.allabouttabletennis.com/basic-table-tennis-rule.html); [Sportradar expedite scenario](https://docs.sportradar.com/table-tennis/live-data-scenarios/during-a-match/expedite-rule) (secondary; Laws §2.15 text not read)
- **Real-world example of a World Team Championships format (London 2026):** groups of 4 played as a round robin, then straight knockout, with best-of-5 singles ties in the order A–X, B–Y, C–Z, A–Y, B–X. Group opponents are kept apart in the first knockout round. — [Team GB explainer](https://www.teamgb.com/article/explained-2026-world-team-table-tennis-championships/MfOiWzUDb54P7wDXE4y7O); [allabouttabletennis WTTC 2026](https://www.allabouttabletennis.com/world-championships-2026.html)
- Table Tennis England's 2026 regulated-competitions rules adopt ITTF 3.7.5.1–3.7.5.4 for groups. — [TTE Regulated Competitions 14.07.26](https://www.tabletennisengland.co.uk/content/uploads/2026/08/A-Regulated-Competitions-14.07.26.pdf)
- **USATT:** sanction fees were replaced by a **$3 per player rating processing fee**, which must be on the entry form and collected at registration. Omnipong entry forms typically list per-event fees (e.g. $30–$55, US Open 2025 $80–$120 tiered) plus a processing fee ($15; US Open $75) plus USATT membership or a tournament pass. — [USATT sanction request form](https://form.jotform.com/241298895122060); [Omnipong entry form example](https://www.omnipong.com/EntryForms/1161-1.pdf) (search summaries; effective date of the $3 fee not confirmed)
- RatingsCentral accepts event submissions, and Zermelo software submits results to it. — [RatingsCentral: Submitting Events](https://www.ratingscentral.com/SubmittingEvents.php)

### Inferences

- Validating the draft's table-tennis list:
  - **Confirmed:** ordered rubbers, a separate tie vs rubber result, team-tie termination (= §3.7.7.5 majority clinch), groups, knockout and warm-up.
  - **Add:** the five named team systems as presets, letter assignment by lot, late doubles nomination, the ITTF 2/1/0 match-point scheme (unplayed loss = 0, which differs from played loss = 1), the "final group match between seeds 1–2 / 2–3" scheduling rule, interval and timeout parameters, and the expedite flag.
- The ITTF tiebreak is a tied-subset-only recursive restart. The FAC tennis method mixes all-RR and subset steps. A configurable builder needs `scope`, `metric` (match_pts | wins | match_ratio | game_ratio | point_ratio | pct_sets | pct_games | h2h), `restart_on_partial_resolution`, `zero_denominator_policy` and a final `lot` step. This validates the draft's "tied-subgroup restart, zero-denominator handling".

### Gaps

- ITTF Laws Chapter 2 (11-point game, win by 2 at 10-all, best of 5/7, §2.15 expedite exact text) was not read in primary form. Values are commonly cited but unverified here.
- "Olympic system" team format: not in the Statutes Ch. 3 under that name. Olympic team events reportedly use doubles followed by 4 singles (matching §3.7.6.3), but no primary source was read.
- WTT-specific regulations, Omnipong organizer fees, the TTA/Zermelo feature set and the USATT rating submission API were not found.

## Cross-cutting: tiebreaks, seeding/byes, schedule estimation, score confirmation, rating freeze, fees and payment flows

### Takeaway

Governing bodies differ materially. Each one's tiebreak order, bye placement, forfeit treatment and rating-reporting rules should be shipped as versioned presets in a generic, admin-editable rule engine. Platforms monetise mainly through **player-paid per-registration service fees through the organizer's own Stripe account**, plus small organizer setup fees and pass-through costs (SMS, escrow).

### Cited Findings

- **Tiebreak contrast:**
  - ITTF: tied subset only, recursive restart, lot ([ITTF 2026 §3.7.5](https://www.hktta.org.hk/referee/application/2026_Statutes_Chapter3.pdf)).
  - USTA: all-RR set and game percentages first, then the tied subset, with head-to-head between every step and a random draw last ([FAC 2025](https://education.delaware.gov/diaa/wp-content/uploads/sites/2/2025/03/2025-friend-at-court.pdf)).
  - USAP: withdrawn, retired or forfeited RR entrants are removed from standings ([USAP 2026 15.B.4.a](https://pickleballcanada.org/wp-content/uploads/2026/04/2026-Rulebook-Change-Document-EN.pdf)).
- **Forfeit and rating interplay:**
  - USAP: withdrawn or forfeited RR results don't count for standings but do count for rating ([USAP 2026](https://pickleballcanada.org/wp-content/uploads/2026/04/2026-Rulebook-Change-Document-EN.pdf)).
  - DUPR: mark them (API) or omit them (club upload) ([DUPR Verified Event Policy](https://www.dupr.com/post/dupr-verified-event-policy)).
  - USTA: walkovers and defaults are coded with reasons, and only completed sets and games count in tiebreaks ([FAC 2025](https://education.delaware.gov/diaa/wp-content/uploads/sites/2/2025/03/2025-friend-at-court.pdf)).
- **Seeding and bye standard:** USTA Table 6 line maps plus bye parity and allocation rules (see Tennis). ITTF schedules the decisive group match last between adjacent seeds. — sources above
- **Score confirmation and integrity:**
  - DUPR requires an independent official when the organizer plays, chronological upload, 48 h submission, organizer-owned corrections, and stored `matchCode` for edits ([DUPR policy](https://www.dupr.com/post/dupr-verified-event-policy); [DUPR RaaS](https://dupr.gitbook.io/dupr-raas/integration-checklist/match-upload-and-management)).
  - UTR monitors Verified events for fraud ([UTR verified](https://utrsports.net/pages/verified)).
- **Rating freeze:** pickleball TDs lock at registration, payment or team-join, or re-check at registration close with forced move-up. DUPR Reset defines the "original rating" as end of day on the registration date. — [PT "Ratings Locked" policy](https://pickleballtournaments.com/tournaments/44c85378-ddf7-4f39-a6ab-12ce371509fa); [DUPR Reset](https://www.dupr.com/post/dupr-rating-reset-how-reset-periods-work)
- **Fees:**
  - PT: $25 setup, $5 + 7.99% from players, organizer-billed $5 per registration when escrowed.
  - UTR: contract percentage plus a verified fee per player.
  - USATT: $3 per player rating fee.
  - R2 Sports: $30 + $1 per registration.
    — sources above

### Inferences

- The draft's "freeze draw rules and rating/seed snapshots before publication" is supported. Make the lock trigger configurable because real platforms vary.
- The draft's workload example (32 matches × 25 minutes ÷ 4 courts = 200 minutes) is arithmetically correct. Per-format duration defaults should come from config (e.g. rally to 15 vs side-out best of 3 to 11, short sets vs best-of-3 full sets). USTA's rest matrix shows that format must feed the scheduler's rest constraints as well as its duration.
- For fees, JEIGER's existing `fee_schedule` resolver can express PT-style "fixed + percent" player fees and organizer setup fees. The pass-through of non-collected fees at event end (PT model) maps to a settlement ledger line.

### Gaps

- No published source was found for schedule-estimation heuristics (minutes per format) from any platform.
- Live-scoring and score-confirmation UX in PT, Playtime and Swish was not researched. Playtime Scheduling and Swish pricing were not found.
- Tournamentsoftware.com, TennisLink/ServeIT, Tournament Desk and Matchplay pricing were not found.
