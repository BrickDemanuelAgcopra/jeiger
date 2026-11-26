# Team-sport tournaments (volleyball, basketball) and general bracket/league engines

Researched 2026-11-25. Scope: volleyball (indoor + beach), basketball (5v5 + 3x3), general engines, team registration/payments, organizer pricing. Several primary sources were unreachable (fiba3x3.com rule PDFs and rules page returned HTTP 403; Toornament developer docs returned 404 at the URLs tried; Challonge v2 docs were found only as a Notion site and not read). Those gaps are listed explicitly. Nothing below the "Inferences" headings is a verified vendor fact.

## Volleyball: pool play, crossovers, brackets, scoring and tiebreaks (AES, USAV, FIVB, beach)

### Takeaway

Volleyball needs two distinct, configurable standings models: an FIVB-style model (wins, then match points 3/3/2/1/0, then set ratio, then point ratio, then head-to-head) and a USAV-style model (match record, head-to-head with special 2-team vs 3+-team handling, set %, point %, and optional _played_ tiebreak sets to 15 only for the last advancing spot). Beach uses best-of-3 to 21/21/15, win by 2, and directors can override scoring — so scoring must be a per-event ruleset, not hardcoded.

### Cited Findings

**FIVB pool ranking (indoor, example: 2021 Women's U20 World Championship)**

- Order: (1) number of matches won; (2) match points — 3-0 or 3-1 win = 3 pts, 3-2 win = 2, 2-3 loss = 1, 0-3/1-3 loss = 0; (2.1) set ratio = sets won / sets lost; (2.2) points ratio = points scored / points lost across all sets; (2.3) if two teams still tied, winner of the last match between them; (2.4) if 3+ teams tied, re-rank using only matches among the tied teams, applying criteria 1 and 2 again — [Volleyball World, W U20 2021 Pool Ranking Criteria](https://en.volleyballworld.com/volleyball/competitions/w-u20-2021/competition/pool-ranking-criteria)
- Forfeits/no-shows count 0 match points and incur FIVB disciplinary sanctions — [Volleyball World, W U20 2021](https://en.volleyballworld.com/volleyball/competitions/w-u20-2021/competition/pool-ranking-criteria); search summary of FIVB documents notes some FIVB events (e.g. Club World Championship) put number of victories before match points while others start with match points — wording varies by event regulation — [Volleyball World Club WCh ranking system](https://en.volleyballworld.com/volleyball/competitions/club-world-championship-men/2022/competition/ranking-system), [Volleyball World World Cup 2019 pool criteria](https://en.volleyballworld.com/en/volleyball/worldcup/2019/competition/poolrankingcriteria)
- Separate from pool standings, the FIVB World Ranking is an Elo-like system: expected result from 6 outcomes (3-0…0-3) weighted +2/+1.5/+1/−1/−1.5/−2; points moved = (actual − expected) × competition weight (Olympics/World Champs 50, VNL/Continental 40) — [Wikipedia: FIVB Senior World Rankings](https://en.wikipedia.org/wiki/FIVB_Senior_World_Rankings), [FIVB announcement](https://www.fivb.com/fivb-launches-advanced-world-ranking-system/) (Wikipedia data partly dated).

**USAV pool tiebreak procedure (Girls National Qualifiers, Boys Bid Tournaments, GJNC/BJNC)**

- Tie in match record among 2+ teams is resolved by Tie Break Rules "even in 3 team pools where all 3 sets are required to be played" — [USAV Tie-Breaker Flow Chart PDF](https://usavolleyball.org/wp-content/uploads/2022/06/Tie-Breaker-Flow-Chart-NEW-FINAL-1.pdf)
- 2 teams tied on match record: "Always broken head to head. No exceptions." — same source
- 3+ teams tied: head-to-head first — a team that beat all others in the tie finishes ahead; a team that lost to all others in the tie is placed behind. If 2 remain tied → head-to-head. If 3+ remain → set percentage. If after set % 2 remain → head-to-head. If 3+ remain and no advancement is at stake → point percentage, then head-to-head if two still tied — same source
- If 3+ remain tied and the tie affects advancement to Gold (GJNC/BJNC) or a Qualifier bid: Playoff Tie Breaker Set(s), each "1 set to 15", ranked by point percentage, "brackets of 2, 3, or 4 teams"; only the _last_ advancing spot is played off; teams with highest point % get the fewest tiebreak sets; with 2 spots available, the highest point % team advances directly and the rest play — same source
- The current manual is the 2026–2027 USAV Boys Championship Manual (has a "Tie Breakers to Determine Pool Finish" section; text not read) — [USAV 2026-2027 Boys Championship Manual](https://usavolleyball.org/wp-content/uploads/2026/11/2026-2027-USAV-Boys-Championship-Manual.pdf)
- No USAV source found that uses point _differential_; USAV uses point _percentage_ — [USAV flow chart](https://usavolleyball.org/wp-content/uploads/2022/06/Tie-Breaker-Flow-Chart-NEW-FINAL-1.pdf)

**Pool → crossover → Gold/Silver/Bronze flows**

- USAV publishes "team flow" masters by entry count (8–16, 17–24, 81–88, 97–104 teams…) built from pools of 4 and 3, with crossover brackets (notably for pools of 3) feeding Gold, Silver and Bronze brackets by pool finish — [USAV 8–16 Open Team Flows (updated 2026-11)](https://usavolleyball.org/wp-content/uploads/2026/11/8-Through-16-Open-Team-Flows-Master-UPDATED.pdf), [USAV 81–88 Club Team Flows](https://usavolleyball.org/wp-content/uploads/2023/12/81-Through-88-Club-Team-Flows-Master.pdf), [USAV 97–104 Club Team Flows](https://usavolleyball.org/wp-content/uploads/2023/12/97-Through-104-Club-Team-Flows-Master.pdf)

**AES (Advanced Event Systems, now a SportsEngine product)**

- Marketed as "purpose-built for volleyball"; automated scheduling that can "create pools, brackets, and playoff rounds" from courts, teams/divisions and event days; "AES Power Rankings" for seeding; staffing network help; transfer team rosters for hotel rooming lists. Registration, payments, pricing, check-in and work-team assignment are not described on the product page — [SportsEngine: AES](https://sportsengine.com/aes)
- AAU Junior Nationals publishes schedule and results through AES — [AAU 2024 Girls Tournament Book](https://image.aausports.org/Volleyball/2024TournamentBook%28Girls%29.pdf)

**Beach volleyball scoring**

- Best of 3; sets 1–2 to 21, set 3 to 15, minimum 2-point lead, no cap; switch sides every 7 points (sets 1–2) and every 5 points (set 3); 30-s technical timeout at 21 combined points in sets 1–2, none in set 3 — [FIVB Beach basic rules](https://www.fivb.com/beach-volleyball/the-game/basic-rules/)
- "Scoring may be modified by Tournament Directors for specific events" — [USA Volleyball Beach QuickGuide v26.1](https://usavolleyball.org/wp-content/uploads/2020/12/QuickGuide-v26.1.pdf)
- FIVB also publishes separate 4x4 beach rules (2023–2024) — [FIVB 4x4 Beach Volleyball Rules](https://www.fivb.com/wp-content/uploads/2024/05/FIVB-4x4_BeachVolleyball_Rules2023_2024-EN_Final.pdf)

### Inferences

- Draft claim "set quotient, point quotient, tie resolution… sets and points kept separate" is **correct** and matches FIVB (set ratio, points ratio). The data model must store per-set scores (not just set totals) to compute point ratio/percentage.
- Draft does not mention two features a volleyball engine must support: (a) _match points_ (3/3/2/1/0, which depends on set score of the match, so standings need the set score, not just W/L); (b) USAV-style _played tiebreak sets_ — a tiebreak criterion that, instead of computing a value, generates new contests (1 set to 15) only when advancement is at stake. The draft's "tiebreak builder: ordered criteria, tied-subgroup restart" covers FIVB 2.4 and USAV's restart behaviour, but a "generate playoff set" terminal step is missing.
- USAV's 2-team rule "always head-to-head" vs FIVB's head-to-head only _after_ ratios shows head-to-head position must be configurable, and head-to-head must be applied differently for 2 vs 3+ tied teams.
- Zero-denominator handling (draft): set ratio with 0 sets lost is a real case (a team that swept every match) — FIVB ratio is undefined; implement as +∞/max ordering. (Inference; no source states FIVB's handling.)
- Pools of 3 commonly play all 3 sets (per USAV text), so "games per match" can be fixed-sets (all sets played) or best-of — the ruleset needs both modes.
- Work teams: the draft's "work/officiating teams as resource commitment (cannot ref while playing)" is plausible and standard in club practice, but I found no primary source documenting it (AES page only mentions "staffing"). Treat as a hypothesis to confirm with organizers; also the natural constraint is "cannot work while playing on any court, and typically works the match after/before its own in the same pool".

### Gaps

- Indoor set target (25, deciding set 15, win by 2, optional caps) was not retrieved from an FIVB/USAV primary document in this session; standard knowledge but uncited here.
- No source found describing how AES, Volleyball Life, AVP/AVPNext, SportsEngine Tourney or TourneyMachine assign work teams/refs, verify USAV club membership, or take deposits. AES product page is silent on these.
- AVPNext/AVP America points and seeding systems not researched (no fetch made).
- Exact current text of the 2026–27 USAV tiebreak section not read (flow chart is the 2022 version).

## Basketball: 5v5 and 3x3 rules, tiebreaks, scheduling, rosters, gate

### Takeaway

Exposure Events is the reference for youth/AAU basketball ops: an AI scheduler with coach-conflict, max-games-per-day/week, back-to-back and venue constraints; tie alerts; AAU/NCAA roster verification; deposits; and QR-coded gate admission. Youth pool tiebreakers commonly use head-to-head then capped point differential (e.g. +20/game, computed only among tied teams). FIBA 3x3 is 10 min or 21 points, first to 2 in OT, and standings cap points at 21/game and exclude forfeit wins.

### Cited Findings

**Exposure Events (basketball) features**

- AI Schedule Engine supports coaches with multiple teams, requests that keep participants from playing at the same time, caps on games per day or per week, back-to-back validation, venue assignment and include/exclude locations, date/time restrictions — [Exposure Basketball features](https://basketball.exposureevents.com/features)
- Brackets: automated placement from standings; single, double, triple elimination or custom templates — same source
- "Advanced tiebreaker rules", standings tie alerts sent to event directors — same source
- Rosters: AAU roster verification; online roster validator for NCAA events; NCAA team/roster importer; NCAA scheduling rules; college coach packets (free creation) and college coach registration with payments — same source
- Payments: tracking for entry fees, coach packets, discounts, deposits; Stripe, Authorize.NET; LeagueApps integration; multi-team/multi-event registration via "EventStore" — same source
- Gate: online gate admission sales, emailed QR receipts scanned at gate, approve/deny admission, optional wristbands — same source; event price types are "Event Fee, College Coaches Packets, Gate, Other" — [Exposure support](https://support.exposureevents.com/hc/en-us/articles/360019966093)
- Scoring: scores auto-update standings/brackets; stats integrations (NBN23, HoopStats, iScore, StatCrew); printable scoresheets — [Exposure Basketball features](https://basketball.exposureevents.com/features)

**Point-differential caps (youth and pro precedents)**

- An Ontario Basketball tournament tiebreak document caps point differential at 20 per game (a 32-point win counts +20) and discards games against teams not in the three-way tie — reported in search summary of [Ontario/Basketball pool tiebreaker 2022 update](https://cdn4.sportngin.com/attachments/document/d230-2819680/Basketball_-_Pool_Play_Tiebreaker_-_2022_Update.pdf) (search snippet; document not fetched)
- NBA Cup used point differential as the second tiebreaker after head-to-head, and it drew criticism for encouraging running up scores late — [SI](https://www.si.com/nba/2023/11/29/point-differential-adds-drama-nba-in-season-tournament), [CBS Sports](https://www.cbssports.com/nba/news/nba-in-season-tournament-how-one-controversial-element-has-generated-heated-debate-among-players-coaches)

**FIBA 3x3**

- One 10-minute period with sudden death at 21 points; tie after regulation → overtime, first team to score 2 points wins; 1-minute interval before OT (2018 rules) — [FIBA 3x3 Official Rules 2018 (KNBB copy)](https://www.basketball.nl/documents/6/2018_3x3Rules_FIBA.pdf), [FIBA news: get to know the rules](https://www.fiba.basketball/en/news/simple-fast-entertaining-get-to-know-the-rules-of-fiba-3x3-basketball)
- Forfeit when a team is not present ready to play at the scheduled start time — [FIBA 3x3 Rules 2018](https://www.basketball.nl/documents/6/2018_3x3Rules_FIBA.pdf)
- Olympic standings tiebreak includes "most points scored on average per game (without considering winning scores of forfeits)" with "a maximum of 21 points per game" considered; an earlier step is head-to-head (win/loss only, within a pool) — [Deseret News on Paris 2024 3x3](https://www.deseret.com/sports/2024/08/03/how-united-states-3x3-basketball-olympics-medal-contention-jimmer-fredette); the full ordered list was not retrieved
- Official current rules and the FIBA 3x3 docs site (fiba3x3.com / fiba3x3.basketball) returned HTTP 403 to automated fetch — [fiba3x3.basketball/rules](https://www.fiba3x3.basketball/rules)

### Inferences

- Draft's basketball scheduling list (multiple gyms, shared coaches, min rest, max games/day, travel, officials) is **validated** by Exposure's feature list; Exposure also adds per-week caps and "do not play at same time as X" requests, which generalize the coach conflict into an arbitrary participant-pair constraint.
- Draft's "capped differential, multi-way ties" is **validated** by the Ontario example; implement differential cap as a per-ruleset integer and the "only games among tied teams" scope as a flag.
- 3x3 standings must exclude forfeit _winning_ scores from points averages and cap per-game points at 21 — a "forfeit score excluded from point-based tiebreaks" flag is needed generally (also relevant to volleyball forfeits).
- 3x3 sudden-death means a "target score OR time limit, whichever first" end condition — the generic ruleset should model end condition as {target, time, both}.
- Gate fees are a distinct product line (spectators), separate from team entry; Exposure models them as an event price type.

### Gaps

- FIBA 3x3 full tiebreak order (win %, H2H, points avg, seeding), team composition (4 players, 3 on court), 12-s shot clock, FIBA 3x3 ranking points and Event Maker / play.fiba3x3.com quota rules: not retrieved from a primary source (403). Need a manual download.
- FIBA 5v5 classification (2 pts win/1 pt loss, then H2H among tied teams) and NFHS tournament guidance not fetched.
- TourneyMachine and Tourney Central capabilities not researched.

## General engines: data models, bracket types, Swiss, grand-final reset, scoring/disputes

### Takeaway

Engines converge on Tournament → Stage (phase) → Group (pool) → Round → Match → (Match game) with explicit progression between stages. Grand-final reset is a stage option (None / Simple / Double-with-reset), not an inherent property of double elimination. Swiss (start.gg) pairs within score tiers using seeding, rematch avoidance and bipartite matching — it is not Mexicano.

### Cited Findings

- Toornament grand final options: **None** (no grand final), **Simple** (one match, formerly the only option), **Double** (two matches generated; second removed if the upper-bracket winner wins the first; if the lower-bracket winner wins, "the Grand Finals is reset"). Changing the winner of match 1 adds/removes match 2 — [Toornament help: Double Finals](https://help.toornament.com/structures/double-finals)
- Toornament also offers "Skip 1st Round" and a Loser Bracket option for structures (linked articles) — same source
- Challonge v1 wrapper exposes `grand_finals_modifier` with values including `single_match` and `skip`/`no_grand_finals` — [achallonge index](https://achallonge.readthedocs.io/en/latest/genindex.html) (v1-era library)
- Challonge API v2 is RESTful, follows JSON:API, base `https://api.challonge.com/v2`, "still under development and subject to change"; API v1 is being deprecated and rate-limited — [Challonge API v2.1 docs (Notion)](https://transparent-pen-8a5.notion.site/Challonge-API-v2-1-Connect-Documentation-ab016fd6b875474b9b67b9d8f8590497), [challonge-api group](https://groups.google.com/g/challonge-api/c/RzrqY79e4Mc)
- Long-standing Challonge feature request for multi-stage (round robin → knockout) — [Challonge UserVoice](https://challonge.uservoice.com/forums/44455-feature-requests/suggestions/543069-multi-stage-tournaments-preliminary-round-robins)
- start.gg Swiss: maximum bipartite matching so as many players as possible are paired; within a point tier, seeding is the tiebreaker for matchups; odd tiers are merged up/down; rematches avoided; round 1 pairs seed 1 vs top seed of bottom half (10 players: 1v6, 2v7) — [start.gg: Swiss algorithm](https://help.start.gg/en/articles/13813717-start-gg-s-swiss-algorithm-and-additional-swiss-info)
- start.gg Swiss setup: pool type Swiss, organizer sets number of rounds (ideally leaving one undefeated) — [start.gg: Swiss on start.gg](https://help.start.gg/en/articles/13813735-swiss-on-start-gg)
- start.gg phases: entrants of one phase become the next phase's entrants; organizers can reorder groups, send to winners or losers side, or seed players directly into later phases; each phase's pool count set separately — [start.gg: progressions between phases](https://help.start.gg/en/articles/13813655-setting-progressions-between-phases), [start.gg: Bracket setup](https://help.start.gg/en/articles/13766174-bracket-setup)
- Melee.gg uses "power pairings" (1 vs 2) in the final Swiss round before a top cut — [Melee.gg help](https://help.melee.gg/?p=1669)
- Open-source `brackets-manager.js` has a glossary of stage/group/round/match and discussion of grand-final rematch — [brackets-docs glossary](https://drarig29.github.io/brackets-docs/user-guide/glossary), [brackets-viewer discussion #102](https://www.github.com/Drarig29/brackets-viewer.js/discussions/102)
- Exposure brackets include triple elimination and custom templates — [Exposure features](https://basketball.exposureevents.com/features)

### Inferences

- Draft hierarchy "Tournament → division → stage → pool/draw/flight → round → contest → component scores" **matches** the Toornament/start.gg/brackets-manager shape (stage ↔ phase, group ↔ pool, match game ↔ set/component). Division sits above stage (Toornament models this as separate tournaments per discipline; start.gg as events).
- Draft's "double elim (loser routing, grand-final reset)" is **correct but incomplete**: reset must be a configurable option {none, single, double-with-reset}, and the second match must be generated conditionally on match 1's result and removed if a score correction flips match 1.
- Draft's "Don't confuse Mexicano with Swiss" is **correct**: Swiss pairs fixed entrants by score tier with rematch avoidance (start.gg). Mexicano (a padel/social format) re-forms _partnerships_ each round from the leaderboard — a rotating-partner format, not a team pairing system. (Mexicano definition is from general knowledge; no source fetched — verify.)
- The "seed-in to a later phase" feature (start.gg) is useful for invite/bid teams in club volleyball and basketball showcases.

### Gaps

- Toornament's API data model (stage types, settings like `size`, `nb_groups`, `grand_final`, `threshold`) not fetched (404 on guessed URLs).
- Challonge v2 resource list (tournaments/participants/matches/match attachments, participant score reporting permissions) not read; Notion doc not fetched.
- start.gg GraphQL schema (Event → Phase → PhaseGroup → Set → Game) not fetched in this session.
- LeagueApps, TeamSnap Tournaments, PlayHQ, Leaguevine: not researched. No sources on scheduling constraint solvers beyond Exposure; score reporting by participants vs admins and dispute flows not sourced.

## Team registration and payments; organizer pricing

### Takeaway

Exposure explicitly tracks deposits, entry fees, discounts, coach packets and gate as distinct price types, with roster verification at the federation level (AAU/NCAA). Per-team "credit" pricing (~$2 per active team per event, per Capterra) is one observed organizer model; I found no verified data for split payments, roster lock deadlines or waivers in these platforms.

### Cited Findings

- Exposure payment tracking covers "entry fees, coach packets, discounts, deposits, and other charges"; event prices types: Event Fee, College Coaches Packets, Gate, Other — [Exposure features](https://basketball.exposureevents.com/features), [Exposure support](https://support.exposureevents.com/hc/en-us/articles/360019966093)
- Exposure pricing reported as $2 per "credit", a credit = an active team in an event (third-party listing) — [Capterra: Exposure Events](https://www.capterra.com/p/147785/Exposure-Events/)
- Premium/showcase basketball gate prices ~$35–45+/day, some passes >$60 (secondary source) — [TickPick organizer blog](https://www.tickpick.com/blog/organizer/how-to-run-a-basketball-tournament)
- Pickleball.com (PickleballTournaments) publishes a tournament pricing/fee plan page (not read) — [Pickleball.com tournament pricing](https://pickleball.com/docs/en/72000615191-tournament-pricing.html); Tournify publishes subscription pricing — [Tournify pricing](https://tournifyapp.com/pricing); QuickScores pricing — [QuickScores pricing](https://quickscores.com/pricing.php) (not read)
- Ultiworld analysis on tournament-organizing economics (not read in detail) — [Ultiworld](https://ultiworld.com/2021/04/21/the-broken-economics-of-tournament-organizing/)

### Inferences

- JEIGER should model team fee vs per-player fee, deposit + balance, and gate admission as separate order-line types; Exposure's price-type list is a good template.
- Federation roster verification (AAU, USAV club membership, NCAA certified events) is an integration point per sport/region, not a generic feature — fits the draft's `EligibilityCheck` entity.

### Gaps

- No sourced data on split payments among team members, roster lock deadlines, waiver capture, refund policies, or deposit deadlines for AES, Volleyball Life, SportsEngine Tourney, TourneyMachine, LeagueApps or TeamSnap.
- Organizer pricing for AES, SportsEngine Tourney, TourneyMachine, LeagueApps, Challonge Premier and Toornament plans not retrieved; Exposure's figure is third-party only.
