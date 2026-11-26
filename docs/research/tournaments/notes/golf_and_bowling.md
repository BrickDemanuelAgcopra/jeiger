# Golf and bowling tournaments: rules, configurable parameters and software patterns (as of 2026-11-25)

Scope note: research covered the governing rules first (USGA/R&A Rules of Handicapping, the USBC Tournament Manager's Manual), then vendor docs. Several primary pages (usga.org Rule pages, golfdigest.com, the USBC 2026-27 Playing Rulebook PDF link) returned 403 or 404 to automated fetches. Where that happened, the same text was read from a mirrored official PDF (the 2024 Rules of Handicapping, mirrored by SCGA) and the USBC Tournament Manager's Manual (2026 update). Items marked "(search snippet)" were seen only in search-result summaries and were not read on the page itself.

## 1. Validating the owner's draft (`00_user_initial_draft.md`) golf and bowling claims

### Takeaway

The draft's golf and bowling capability lists hold up against the governing rules. Its bowling example formula and worked numbers are arithmetically correct and match USBC convention (drop fractions). It needs three refinements:

- Make the basis and percentage configurable. USBC's own sample rules use 100% of 230, not 90% of 200.
- Define the entering average precisely. USBC Rule 319 requires the highest qualifying league average over a minimum number of games.
- Golf handicaps need a licensing step, which the draft hints at ("approved data access"). USGA licensing rules out offering any alternative handicap value.

### Cited Findings

- **Draft formula `floor(max(0, 200 − avg) × 0.90)`, avg 160 → 36/game.** Correct: (200 − 160) × 0.90 = 36.0. USBC's own example table uses the same mechanics with fractions dropped. At basis 200, a 120 average gets 64 / 72 / 80 pins at 80% / 90% / 100%. At 90%, a 115 average gets 76 (85 × 0.9 = 76.5, fraction dropped) and a 95 average gets 94 (94.5 dropped) — [USBC "Handicap Facts"](https://images.bowl.com/bowl/media/legacy/internap/bowl/rules/pdfs/Handicap%20Facts.pdf)
- **Draft worked series: 170 + 180 + 160 = 510 scratch, 618 with handicap.** Correct: 510 + 3 × 36 = 618. Handicap is applied per game, so it is ×3 for a 3-game series. (The arithmetic is mine; the per-game convention is shown in the USBC table above.)
- **Basis and percentage vary by event.** USBC's sample Adult and Youth handicap tournament rules both say "Handicap will be 100 percent of 230" — [USBC Tournament Manager's Manual, 2026 update](<https://images.bowl.com/bowl/media/assets/usbc/rules/general%20pdfs/usbc-tournament-managers-manual-(2026-update).pdf>). Secondary sources describe 80/90/100% of 200, 210 or 220 as typical for leagues — [bowlingball.com](https://bowlingball.com/BowlVersity/how-to-calculate-bowling-handicap)
- **USBC's study on percentages.** Over four years of handicap leagues, 75–90% handicap almost never let below-median teams win. Even at 100%, higher-average teams won 70 of 100 championships, and "an exact 50-50 distribution ... would result only if a 116% handicap was used" — [USBC Handicap Facts](https://images.bowl.com/bowl/media/legacy/internap/bowl/rules/pdfs/Handicap%20Facts.pdf)
- **Golf: the draft's pairing group ≠ competitive team, and one scorecard feeding several competitions.** Both match Golf Genius's model:
  - one round can hold several "tournaments" (stroke play, match play, Stableford, quota, skins);
  - multi-round competitions are separate tournaments that aggregate rounds;
  - pairings are created as a separate step ("Rounds > Create New Pairings"), and divisions, flights and teams are per round.
    — [Golf Genius help: Rounds menu](https://intercom.help/tournament-management/en/articles/10778486-the-rounds-menu); [Key concepts](https://intercom.help/tournament-management/en/articles/10778476-key-concepts-and-terminology); [Multi-round tutorials](https://intercom.help/tournament-management/en/articles/10777194-guide-to-our-multi-round-event-tutorials) (search-result summaries)
- **Golf "handicap needs validated module + approved data access".** Confirmed and sharpened. The USGA's Golfer Product Access (GPA) program lets licensed third parties:
  - retrieve a Handicap Index, scoring records, Course Rating and Slope Rating;
  - calculate Course or Playing Handicap;
  - post scores.

  It also says "A GPA provider may not provide an alternative handicap system." It costs $6,000/yr, requires a signed agreement, and covers the US and its territories only — [USGA GPA application form (jotform-hosted)](https://form.jotform.com/222006675143146)

- **Terminology.** USBC now speaks of "USBC Certified" tournaments and "certify each tournament", not "sanctioned" — [USBC TMM 2026](<https://images.bowl.com/bowl/media/assets/usbc/rules/general%20pdfs/usbc-tournament-managers-manual-(2026-update).pdf>). The draft's term "sanctioning" should become "certification" for USBC.

### Inferences

- The `HandicapRule` entity in the draft should store:
  - `basis` (int);
  - `percent` (stored as an integer basis-point value, not a float — per the JEIGER money and number rules);
  - `rounding` (default: drop fractions);
  - `floor_at_zero` (bool);
  - an optional `max_handicap` cap;
  - `applies_per` (game);
  - an `average_source_policy` (Rule 319 default plus alternatives).

  The worked example becomes a unit-test fixture.

- Compute integer-only: `handicap = (max(0, basis − avg) × pct_bp) div 10000`. Here `avg` is itself the truncated integer average (USBC drops average fractions — [bowlingball.com](https://bowlingball.com/BowlVersity/how-to-calculate-bowling-handicap), secondary).

### Gaps

- I could not read the exact 2026-27 USBC Playing Rulebook wording on handicap rounding or caps: the official PDF URL returned 404 / an XML error. The "drop fractions" convention rests on USBC's Handicap Facts table plus secondary sources.

## 2. Golf formats, tee sheets, live scoring and software (Golf Genius, GolfStatus, Squabbit etc.)

### Takeaway

Leading golf software models a round as the scoring unit. Many competitions (gross/net stroke, Stableford, match, skins, team formats) are computed from one set of hole scores. Pairings, tee times and flights are separate per-round objects. The market splits into club/association suites on annual subscription (Golf Genius ≈ $4.3k/yr), a few per-event or quote-based vendors (GolfStatus), and free social apps (Squabbit).

### Cited Findings

- **Golf Genius round model.** Rounds hold multiple competitions; multi-format events link per-format tournaments into an aggregate; pairings are created in a separate step from tournament setup — [Golf Genius Rounds menu](https://intercom.help/tournament-management/en/articles/10778486-the-rounds-menu); [Popular tournament formats](https://intercom.help/tournament-management/en/articles/10778568-popular-tournament-formats) (search-result summaries)
- **Golf Genius allowance help article.** Allowances "may be adjusted based on field size and the desired equity". In match play the lowest Playing Handicap plays off zero ("Net Off Low"). For plus handicaps "0" is the reference point — [Golf Genius: Handicap allowance recommendations](https://intercom.help/tournament-management/en/articles/10777812-handicap-allowance-recommendations)
- **Golf Genius pricing.**
  - TM Premium is $4,275/yr plus $500 onboarding; Trip Management starts at $149 — [golfgenius.com/tm](https://www.golfgenius.com/tm) (search snippet).
  - A third-party listing shows a "Club" plan at $1,300/yr plus $200 onboarding — [FitGap](https://us.fitgap.com/products/038793/golf-genius).
  - Competitor Live Tourney advertises $2,700/yr, "37% LESS than Golf Genius" — [Live Tourney pricing](https://www.livetourney.com/pricing) (search snippet).
- **Squabbit** (social/organizer app):
  - Free: "no paywalls, no per-event fees, and no caps on players or teams" (up to 1,000 players / 500 teams); in-app purchases are tips — [Capterra](https://www.capterra.com/p/10045332/Squabbit/); [App Store](https://apps.apple.com/us/app/id1556538444).
  - Features: 30+ formats incl. skins, match play, Stableford; auto-flighting by gender/age/handicap; closest-to-pin, longest drive; shotgun starts — [Capterra](https://www.capterra.com/p/10045332/Squabbit/).
  - GetApp lists "$0.3 per user per month", which conflicts with the free model — [GetApp](https://www.getapp.com/all-software/a/squabbit/).
- **GolfStatus.** "Enterprise pricing, annual or per-event contracts", with no public price — [PlayThru comparison 2025](https://www.golfplaythru.com/blog/8-of-the-top-golf-scoring-apps-compared) (search snippet; a competitor's blog).
- **Third-party golf APIs are partner-gated.**
  - TheGrint Connect offers read-only, user-level API access to selected partners — [TheGrint](https://thegrint.com/range/post/thegrint-connect-unlock-new-opportunities-through-our-api).
  - England Golf and NZ run DotGolf "ISV API" partner endpoints — [England Golf ISV API docs](https://isvapi.whsplatform.englandgolf.org/v1documentation) (search snippets).

### Inferences

- A JEIGER golf model should be: `Round` (course version + tee) → `Scorecard` (hole scores) → N `Competition` views, each with its own format, allowance and gross/net setting. Pairings, tee sheet and shotgun hole assignments are a separate `PairingGroup` layer, and flights are per competition.
- The free tier of the social segment (Squabbit) sets price expectations for casual organizers. Premium value has to come from payments, entries and official-handicap integrations, not from format support.

### Gaps

- I did not reach primary docs for BlueGolf, Tagmarshal (pace-of-play GPS), 18Birdies or GolfLogix. Their attestation and marker workflows and cut rules are unverified here.
- The specifics of the Golf Genius player-scoring "attest/lock" step were not found.
- Cuts ("top N and ties") are standard tournament practice, but I found no vendor doc to cite.

## 3. World Handicap System: formulas, allowances, stroke index, net double bogey, and who may compute

### Takeaway

The current WHS rules are the Rules of Handicapping "Effective January 2024" (USGA/R&A joint). In it:

- Course Handicap = HI × (Slope/113) + (CR − Par), rounded to the nearest whole number;
- allowances apply to the **unrounded** Course Handicap;
- net double bogey = par + 2 + strokes received.

Allowances are recommendations that the Committee sets, and Scotland (from 1 Apr 2026) formally lets clubs vary them. Third parties may compute Course and Playing Handicaps only under licence (USGA GPA, about $6k/yr, US only). Nobody may offer an alternative "handicap".

### Cited Findings

- **Edition.** "Rules of Handicapping — Effective January 2024", © 2023 USGA and R&A, jointly administered worldwide — [2024 Rules of Handicapping PDF (SCGA mirror)](https://www.scga.org/pdfs/2024%20Rules%20of%20Handicapping.pdf). Golf Canada launched this revision on 17 Jan 2024 — [Golf Canada WHS](https://golfcanada.ca/world-handicap-system/).
- **Rule 6.1a (18 holes).** Course Handicap = Handicap Index × (Slope Rating ÷ 113) + (Course Rating − par). "Rounding to the nearest whole number is the final step of the calculation." The "CR − par" term was the 2024 change for UK and Ireland, bringing them in line with other jurisdictions — [RoH 2024](https://www.scga.org/pdfs/2024%20Rules%20of%20Handicapping.pdf); [National Club Golfer](https://www.nationalclubgolfer.com/whs/course-rating-minus-par-impact/)
- **Rule 6.1b (9 holes).** CH = (HI ÷ 2, rounded to the nearest tenth) × (9-hole Slope ÷ 113) + (9-hole CR − 9-hole par). Appendix E covers 9-hole stroke index allocation — [RoH 2024](https://www.scga.org/pdfs/2024%20Rules%20of%20Handicapping.pdf)
- **Rule 3.1b, net double bogey.** "Par of the hole + 2 strokes + any handicap stroke(s) that the player receives on that hole" (minus any strokes a plus player gives back). It equals the lowest score that earns zero Stableford points — [RoH 2024](https://www.scga.org/pdfs/2024%20Rules%20of%20Handicapping.pdf)
- **Handicap Index.** Best 8 of the last 20 score differentials; established from 54 holes in any mix of 9- and 18-hole rounds. NDB replaced ESC — [Golf Canada WHS](https://golfcanada.ca/world-handicap-system/)
- **Appendix C allowances (2024 edition, verbatim table).**
  - Stroke play: Individual 95%; Individual Stableford 95%; Individual Par/Bogey 95%; Individual Maximum Score 95%; Four-Ball 85%; Four-Ball Stableford 85%; Four-Ball Par/Bogey 90%.
  - Match play: Individual 100%; Four-Ball 90%; Foursomes 50% of combined team handicap.
  - Other:
    - Greensomes and Pinehurst/Chapman 60% low / 40% high.
    - Best 1 / 2 / 3 / 4 of 4 stroke play: 75% / 85% / 100% / 100%.
    - Scramble 4-player 25/20/15/10%; 3-player 30/20/10% (new in 2024); 2-player 35/15%.
    - Doubles/Better Shot 100%.
    - Best 1 / 2 / 3 / 4 of 4 Par/Bogey: 75% / 80% / 90% / 100%.
  - "Allowances may be adjusted for different field sizes and/or the make-up of the field". The 95% is designed to give a medium-sized field "a similar chance of finishing in the top 10% when playing well". The National Association sets allowances or delegates them to clubs — [RoH 2024, Appendix C](https://www.scga.org/pdfs/2024%20Rules%20of%20Handicapping.pdf)
- **Application details.**
  - Allowances apply to the unrounded Course Handicap.
  - In match play the lowest plays off 0 and the others get the difference.
  - Since 2024, team match play applies the % to the difference, not to each individual.
  - Plus handicaps give strokes back starting at stroke index 18.
  - Four-Ball strokes stay the same if the low player cannot play.

  — [R&A Appendix C](https://www.randa.org/roh/appendices/appendix-c); [RoH 2024 summary of changes](https://www.scga.org/pdfs/2024%20Rules%20of%20Handicapping.pdf)

- **Golf Genius / USGA shamble etc.** Golf Genius states its allowances are USGA/R&A recommendations for medium-size net fields — [Golf Genius](https://intercom.help/tournament-management/en/articles/10777812-handicap-allowance-recommendations). There is no official shamble allowance in Appendix C.
- **Regional variation in 2026.** From 1 April 2026, Scottish Golf lets committees set singles allowances of 85/90/95/100%, and four-ball stroke/Stableford/V-Par allowances of 75/80/85/90%. "95% is still deemed the most fair and equitable" for 30–100-player fields. Allowances for non-qualifying formats are "under consideration with further updates to follow at the end of the 2026 playing season" — [Scottish Golf notice (via National Club Golfer)](https://www.nationalclubgolfer.com/wp-content/uploads/2026/04/change-to-recommended-handicap-allowances-v2.pdf). England Golf delayed similar changes, with none before 2028 — [National Club Golfer](https://www.nationalclubgolfer.com/whs/england-golf-delay-playing-handicap-allowance-changes/) (search snippet).
- **Who may compute: USA.**
  - The USGA GPA program permits licensed third parties to retrieve the HI and calculate Course/Playing Handicap.
  - It forbids "an alternative handicap system" or anything that "may cause confusion with the WHS".
  - It costs $6,000/yr and covers the US and its territories.
  - The Course Rating database and the formula are described as USGA copyright works.

  — [GPA form](https://form.jotform.com/222006675143146). The GHIN end-user licence is "limited, personal, non-commercial" — [GHIN Terms](https://www.usga.org/content/usga/home-page/Handicap-ghin/ghin-terms-of-service.html) (search snippet). The GHIN API is not public — [SportsFirst blog](https://www.sportsfirst.net/post/what-is-the-ghin-api-the-complete-guide-for-u-s-golf-app-developers) (vendor opinion).

- **Who may compute: Australia.** "Tier 3" software providers are "accredited to integrate with ... GOLF Link" and commit to full WHS compliance (archived 2019 page) — [Golf Australia archive](https://archive.golf.org.au/2021/02/tier-3-companies/)
- **Who may compute: Philippines.**
  - NGAP states that only NGAP is USGA-authorized to issue Handicap Indexes in the Philippines — [ngap.ph](https://ngap.ph/ngap-services/).
  - In Jan 2024 NGAP moved its WHS provider from Silicon Computer & Telecoms to DotGolf — [Tribune](https://tribune.net.ph/2024/01/17/facebook-of-golf); [SPIN.ph](https://www.spin.ph/golf/ngap-sets-elections-on-april-5-amid-whs-controversy-a1373-20240201).
  - In July 2026 NGAP raised the handicapping fee from the previous ₱500/yr — [Manila Bulletin](https://mb.com.ph/2026/07/07/new-handicapping-rate-makes-all-ph-golfers-ngap-stakeholders).
  - A 2024 report says some local golfers created their own handicap system after the old one was terminated — [Tribune](https://sports.tribune.net.ph/2024/03/22/pinoy-golfers-create-own-handicap-system).

### Inferences

- It is **safe and common** to compute Course Handicap and Playing Handicap from a user-entered or licensed HI plus published CR/Slope/Par, using organizer-chosen allowances. This is what every tournament app does.
- It is **not safe** to compute or display a JEIGER-calculated "Handicap Index", or to post scores as official, without a national-association licence: GPA in the US, a GOLF Link Tier 3 accreditation in Australia, an NGAP/DotGolf ISV in the Philippines. Use names like "JEIGER rating" or "event handicap" for any in-app estimate, and record the HI source and date (the draft's `HandicapSnapshot`).
- Course Rating and Slope data are themselves licensed (USGA copyright). Organizer-entered values from the scorecard are the practical fallback.
- The admin-panel config should cover:
  - `allowance_pct` per competition (default from the Appendix C table, editable);
  - `team_allowance_mode` (individual vs on-difference);
  - `net_off_low` for match play;
  - plus-handicap give-back starting at SI 18;
  - `ndb_cap` for handicap-posting views.

### Gaps

- The next scheduled WHS revision date was not found. Revisions have come in 2020 and 2024, and a 2028 cycle is not confirmed.
- I found no Golf Canada third-party API or partner policy text. The Golf Australia partner page is an archive from 2019.
- I found no published NGAP/DotGolf ISV terms for the Philippines (DotGolf ISV docs exist for NZ and England).

## 4. Bowling: USBC tournament rules, averages, formats (Baker, stepladder, match play), certification, PBF

### Takeaway

USBC Rule 319 defines the default entering average, and organizers can override it by tournament rule. The default is the previous season's highest of:

- a single USBC league average of 21 or more games, or
- a composite of all USBC leagues.

Two automatic bumps apply:

- a current average at least 10 pins higher (21+ games) replaces it;
- a 12-month tournament average at least 15 pins higher (21+ games) replaces it.

Wrong averages that increase handicap mean disqualification. Prize-fund rules (Rule 308) are strict:

- prize money is held in trust;
- at least 1 prize per 10 entries unless stated otherwise;
- with 100+ entries, first place may not exceed 40% of the fund;
- no co-mingling of events.

In the Philippines the governing body is the Philippine Bowling Federation (not "Congress"), under World Bowling rules.

### Cited Findings

- **Rule 319a-1, entering average.** "The bowler is required to submit the previous season's highest average of: a) A single USBC league average based on a minimum of 21 games; or b) A composite average of all USBC leagues, including leagues with less than 21 games". This applies "unless the tournament rules state otherwise". Only USBC league averages are accepted. Youth (Rule 318) uses 12 games — [USBC TMM 2026](<https://images.bowl.com/bowl/media/assets/usbc/rules/general%20pdfs/usbc-tournament-managers-manual-(2026-update).pdf>)
- **Rule 319a-2.** If the bowler's current average for 21+ games is 10 or more pins above the prior-season average, the current average must be used.
- **Rule 319a-3.** An incorrect average that "resulted in greater handicap or a lower classification" is grounds for disqualification. If the submitted average is higher than the correct one, prizes are paid on the submitted average.
- **Rule 319e.** If the 12-month accumulated tournament average (minimum 21 games) exceeds the entry average by 15 or more pins, the bowler must use it. Failure means forfeit of fees and prizes and possible suspension.
- **Rule 319d.** The bowler must keep a 12-month record of tournament scores and winnings.
- **Manager's power.** Management may always raise an average before bowling.

  — all from [USBC TMM 2026](<https://images.bowl.com/bowl/media/assets/usbc/rules/general%20pdfs/usbc-tournament-managers-manual-(2026-update).pdf>)

- **Sample USBC handicap tournament rules.**
  - Competition limited to 2 entries per event (Rule 315, re-entry cap).
  - Handicap 100% of 230.
  - Bowlers without a qualifying average bowl scratch.
  - Teams of five.
  - Fees split into prize fee $12 + expense fee $13, optional all-events $5.
  - Prize ratio at least 1 in 10 (team/doubles/singles) and 1 in 15 (all-events).
  - Non-members join or pay a participation fee (Rule 300c).

  — [USBC TMM 2026](<https://images.bowl.com/bowl/media/assets/usbc/rules/general%20pdfs/usbc-tournament-managers-manual-(2026-update).pdf>)

- **Absentee scores.**
  - Adult tournaments: a missing player scores zero.
  - USBC youth: one absentee per prepaid 4- or 5-player team = entering average − 10 + handicap.

  — [USBC TMM 2026](<https://images.bowl.com/bowl/media/assets/usbc/rules/general%20pdfs/usbc-tournament-managers-manual-(2026-update).pdf>)

- **Rule 308 prize defaults.**
  - The last place prize must be at least the prize fee.
  - At least one prize per 10 entries "or major fraction thereof".
  - All prize money in an event or division is returned to that event, never co-mingled.
  - With 100+ entries, 1st place may not exceed 40% of the fund, and 2nd must be at least ½ of 1st.
  - Prize money is "held in trust".
  - Free or reduced entries require management to pay the prize fee into the fund.
  - Late fees must be labelled.
  - USBC cautions against guaranteed prizes and may require a bond.

  — [USBC TMM 2026](<https://images.bowl.com/bowl/media/assets/usbc/rules/general%20pdfs/usbc-tournament-managers-manual-(2026-update).pdf>)

- **Baker format.** Team members bowl consecutive frames to make one team game. With five players: #1 bowls frames 1 and 6, #2 bowls 2 and 7, and so on. In doubles, player 1 bowls the odd frames and player 2 the even frames. The captain sets the order and may change it between games. Other modified formats documented: Scotch Doubles (two variants), No-Tap, 3-6-9, Best Ball and Headpin (100- or 120-point scoring). Modified formats need natural and artificial pin counts kept for award claims — [USBC TMM 2026](<https://images.bowl.com/bowl/media/assets/usbc/rules/general%20pdfs/usbc-tournament-managers-manual-(2026-update).pdf>)
- **Certification.** Tournaments are "USBC Certified". Organizers may certify each event or apply online for a comprehensive certification covering all dates and centers. The manager's checklist includes: entering average (Rule 319), handicap/classified/scratch, membership card checks, squads, lane prep and side pots — [USBC TMM 2026](<https://images.bowl.com/bowl/media/assets/usbc/rules/general%20pdfs/usbc-tournament-managers-manual-(2026-update).pdf>)
- **PBA stepladder (examples).**
  - 2025 PBA Players Championship: round-robin match play, top 4 straight to the stepladder, seeds 5–9 to a preliminary show — [search summary of PBA/bowlinglife coverage](https://bowlinglife.eu/mccune-wins-four-in-prelim-reaches-2025-pba-players-championship-finals).
  - 2024 Tour Finals: the top two 2-game totals meet in a one-game match "no carry-over pins" — [PBA](https://www.pba.com/tournaments/2024/pba-tour-finals) (search snippet).
- **Philippines.**
  - The Philippine Bowling Federation (PBF) organizes the Philippine International Open, sanctioned by the Asian Bowling Federation and World Bowling. World Bowling rules apply where PBF rules are silent.
  - Senior divisions use **age-based handicap**: +1 pin per year over 60 (45th PIO), or bracket tables, e.g. 61–65 = 4 (43rd PIO).

  — [45th PIO rules](https://ABF-Online.org/zipped/45thphil_Rules.pdf); [43rd PIO rules](https://ABF-Online.org/zipped/43rdphil_Rules.pdf) (search snippets)

### Inferences

- The `AverageSnapshot` entity should store: source (league / composite / current / tournament), games count, season, verification URL or ID, and which of the bumps (319a-2, 319e) applied.
- Organizers need an "average policy" builder with the USBC defaults pre-filled (21 games, +10 current, +15 tournament, no average = scratch), plus an organizer override for raising an average before bowling.
- The handicap type should be pluggable: percentage-of-basis (USBC) **or** age-based (PBF seniors).
- Bowling stepladder: seed N plays N−1, the winner plays the next seed up, and the top seed waits. The PBA "bonus pins" in round-robin match play is a configurable parameter. I could not confirm its value (commonly cited as 30 pins per win) — see Gaps.
- Prize-fund guards (payout ratio, 40% cap, no co-mingling, prize fee portion held in trust) map onto ledger constraints. Separating "prize fee" from "expense fee" in the `OrderLine` is a direct requirement for USBC-certified events.

### Gaps

- The text of the current USBC Playing Rulebook 2026-27 could not be retrieved (404). Rule numbers above come from the 2026 TMM.
- The PBA round-robin bonus-pin value (often stated as 30 pins per match win) was **not confirmed** from a primary source.
- I found no PBF rule on entering averages or average verification. There is no Philippine equivalent of USBC average lookup.
- "Squads and lane assignments" mechanics (lane pairs, moving pairs per game) are mentioned in the TMM checklist (grouping entries by average, "Group entries according to the entering averages") but there is no detailed algorithm.

## 5. Bowling software, scoring integration and pricing

### Takeaway

League and tournament software is a desktop-plus-web pattern: CDE's BLS (about $149/season edition) uploads to LeagueSecretary.com, a CDE/NABSO joint venture. Integration with Brunswick and QubicaAMF center scoring has no public API: it is file export, or a licensed agent installed via a reseller.

### Cited Findings

- **CDE BLS.**
  - BLS-2025 Standard: $149, uploads to LeagueSecretary.com included. Each season's edition replaces the prior.
  - The automatic-scoring (center) edition is "Quote".
  - The Professional edition is for home use and does not connect to scoring.

  — [CDE shop BLS-2025 Standard](https://shop.cdesoftware.com/bls-2025-standard); [BLS-2026 Professional](https://shop.cdesoftware.com/bls-2026-professional)

- **LeagueSecretary.com.** Described as "a joint venture between CDE Software of Seattle, Wa. and NABSO, LLC of Surprise, Az." — [LeagueSecretary about](https://leaguesecretary.com/about)
- **Compatible scoring systems.** CDE lists Brunswick Sync, Vector Plus, Vector and QubicaAMF Conqueror models as compatible — [CDE KB](https://cdesoftware.smartertrack.com/kb/a3714/compatible-scoring-systems.aspx)
- **Brunswick Sync access.**
  - LeaguePals: Sync requires exporting scores for each league — [LeaguePals help](https://leaguepals.freshdesk.com/support/solutions/articles/44002494339-brunswick-sync-export-scores).
  - LANETALK: its Sync integration requires a Brunswick "Lanetalk Interface" license from a reseller plus an agent on the Sync server — [LANETALK](https://lanetalk.com/brunswick).
- **Alternative pricing.** A league manager on LANETALK is $500/yr flat — [LANETALK](https://lanetalk.com/?p=4603) (search snippet).
- **Brackets and side pots.**
  - Permitted as optional-fee high game/series jackpots or brackets "based solely on merit pinfall".
  - Youth brackets must return 100% as scholarships (Rule 400).
  - Rule 15 bans any format that violates local, state or federal gambling law.
  - Calcutta pools "violate Federal Law and USBC Rule 15".

  — [USBC TMM 2026](<https://images.bowl.com/bowl/media/assets/usbc/rules/general%20pdfs/usbc-tournament-managers-manual-(2026-update).pdf>)

### Inferences

- JEIGER should launch with **manual or organizer score entry** (game totals, as the draft says). Center-scoring integration needs vendor partnership agreements (Brunswick reseller licence, QubicaAMF) and should be treated as an R5+ "integration" item, not assumed.
- Brackets, skins and side pots: allowed only as skill-based contests where entrants pay to have their own scores considered. Never allow third-party betting on others (Calcutta-style).
  - Youth: prizes must be scholarships, 100% returned.
  - The Philippines needs local legal review: no PAGCOR or prize-law source was researched here.
  - The admin panel should keep side games behind a region flag that defaults off (fits JEIGER's `can()` geo step).
- Golf skins pools with cash payouts carry the same caveat. No golf-specific legal source was found.

### Gaps

- I found no published QubicaAMF third-party API.
- I found no pricing for TournamentBowl or Tournament Director, and no BowlNow product details. The tournamentbowl.com domain appears only as a file host in search results.
- I did no jurisdiction-specific gambling or prize-promotion law research: US state law, Philippines PAGCOR / DTI sales-promotion permits.
