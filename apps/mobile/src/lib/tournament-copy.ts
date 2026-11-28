/**
 * What the phone's tournament screens say, in English and Spanish (TASK-244g ·
 * `TRN-4`, `TRN-9`).
 *
 * The phone has no message catalogue, so the words live here as one table per
 * language: Spanish on a device set to Spanish, English everywhere else — the
 * device-language read `rps-payment-copy.ts` makes. The web's tournament pages
 * (TASK-244e) have not shipped, so there is no catalogue to hold these to word
 * for word yet; when they land, a test like `p211b`'s should compare the two.
 *
 * Every status is **worded**, never printed as its enum (q459), and each table is
 * total over its contracts list — `satisfies Record<…>` makes a new state a
 * compile error here rather than a raw `pending_partner` on somebody's screen.
 * `{n}`-style placeholders are filled by `fill`.
 *
 * TASK-244i: the browse list, the organizer's name, a partner named by email
 * and the join link that claims it, and a paid entry's share — paid by card on
 * the web (q688, q1369) or offline to the organizer. `paid_entry_not_available`
 * is gone: the API stopped answering it when paid entry shipped (TASK-244c).
 *
 * TASK-246: a team's name and roster (players and coaches invited by account,
 * q1383), the roster refusals, and volleyball's and basketball's rules lines.
 */

import type {
  TeamTieSystem,
  TeamRubberStatus,
  AdmissionState,
  GolfCompetition,
  BasketballVariant,
  DrawSource,
  TournamentEntryKind,
  TournamentFormat,
  TournamentMatchBracket,
  TournamentMemberRole,
  TournamentMemberStatus,
  TournamentPaymentState,
  TournamentRulesetSettings,
  TournamentSport,
  TournamentStatus,
} from '@jeiger/contracts';
import { tournamentPoolLetter } from '@jeiger/contracts';

export const TOURNAMENT_LANGUAGES = ['en', 'es'] as const;
export type TournamentLanguage = (typeof TOURNAMENT_LANGUAGES)[number];

/** The refusals a player's act can meet, plus `can()`'s steps; anything else reads the API's sentence. */
export const TOURNAMENT_PLAYER_REFUSALS = [
  'not_found',
  'transition',
  'registration_closed',
  'already_entered',
  'offer_expired',
  'invite_expired',
  'hold_expired',
  'rail_unavailable',
  'payee_unpayable',
  'partner_required',
  'partner_invalid',
  // TASK-246: a team's name and its roster.
  'team_name_required',
  'roster_full',
  'coaches_full',
  'roster_invalid',
  // TASK-247: a golf or bowling card.
  'course_required',
  'invalid_scorecard',
  'scorecard_stale',
  // TASK-245b: a rubber of a table tennis team tie.
  'tie_rubber_refused',
  'flag',
  'geo',
  'mode',
  'plan',
  'role',
  'quota',
  'network',
] as const;
export type TournamentPlayerRefusal = (typeof TOURNAMENT_PLAYER_REFUSALS)[number];

export interface TournamentCopy {
  readonly listTitle: string;
  readonly listSubtitle: string;
  readonly entriesHeading: string;
  readonly noEntries: string;
  readonly organizedHeading: string;
  readonly organizedNote: string;
  readonly profileLink: string;
  readonly closed: string;
  readonly missing: string;
  readonly detailTitle: string;
  readonly rulesHeading: string;
  readonly rulesPending: string;
  readonly divisionsHeading: string;
  readonly noDivisions: string;
  readonly free: string;
  readonly fee: string;
  readonly places: string;
  readonly waitlisted: string;
  readonly full: string;
  readonly register: string;
  readonly registerFor: string;
  readonly joinWaitlist: string;
  readonly choosePartner: string;
  readonly partnerHint: string;
  readonly noFriends: string;
  readonly friendsOff: string;
  readonly unnamed: string;
  readonly sendInvite: string;
  readonly cancel: string;
  readonly registered: string;
  readonly yourEntry: string;
  readonly invitedBy: string;
  readonly inviteUntil: string;
  readonly offerUntil: string;
  readonly acceptInvite: string;
  readonly declineInvite: string;
  readonly acceptOffer: string;
  readonly withdraw: string;
  readonly withdrawConfirm: string;
  readonly withdrawYes: string;
  readonly keep: string;
  readonly drawHeading: string;
  readonly bracket: string;
  readonly pool: string;
  readonly round: string;
  readonly final: string;
  readonly semifinal: string;
  readonly quarterfinal: string;
  readonly thirdPlace: string;
  readonly toBeDecided: string;
  readonly versus: string;
  readonly winner: string;
  readonly drawLoading: string;
  readonly drawFailed: string;
  readonly seed: string;
  readonly winnerOf: string;
  readonly loserOf: string;
  /** TASK-245a (q1375): a double elimination's brackets and its grand final. */
  readonly winnerOfIn: string;
  readonly loserOfIn: string;
  readonly brackets: Readonly<Record<TournamentMatchBracket, string>>;
  /** A bracket as a side's source names it ("winners'"). */
  readonly sourceBrackets: Readonly<Record<TournamentMatchBracket, string>>;
  readonly grandFinal: string;
  readonly grandFinalReset: string;
  readonly winnersFinal: string;
  readonly losersFinal: string;
  readonly poolPlace: string;
  readonly match: string;
  readonly scoring: {
    readonly side_out: string;
    readonly rally: string;
    readonly advantage: string;
    readonly no_ad: string;
  };
  readonly games: string;
  /** TASK-245: tennis and table tennis. */
  readonly sets: string;
  readonly finalSets: string;
  readonly setTiebreak: string;
  readonly advantageSet: string;
  readonly matchTiebreak: string;
  readonly tableTennisGames: string;
  readonly singleGame: string;
  readonly finalGames: string;
  readonly cap: string;
  readonly minutes: string;
  readonly tournamentStatus: Readonly<Record<TournamentStatus, string>>;
  readonly admission: Readonly<Record<AdmissionState, string>>;
  readonly entryKind: Readonly<Record<TournamentEntryKind, string>>;
  readonly format: Readonly<Record<TournamentFormat, string>>;
  readonly refusal: Readonly<Record<TournamentPlayerRefusal, string>>;
  readonly unknownProblem: string;
  /* TASK-244i */
  readonly browseHeading: string;
  readonly browseNote: string;
  readonly browseEmpty: string;
  readonly browseFailed: string;
  readonly sportAll: string;
  readonly sport: Readonly<Record<TournamentSport, string>>;
  readonly showMore: string;
  readonly organizedBy: string;
  readonly partnerByFriend: string;
  readonly partnerByEmail: string;
  readonly partnerEmailLabel: string;
  readonly partnerEmailHint: string;
  readonly partnerEmailInvalid: string;
  readonly invitedByEmail: string;
  readonly shareDue: string;
  readonly payBy: string;
  readonly payOnWeb: string;
  readonly payOnWebNote: string;
  readonly offlineNote: string;
  readonly paymentStatus: Readonly<Record<TournamentPaymentState, string>>;
  readonly joinTitle: string;
  readonly joinIntro: string;
  readonly joinSignIn: string;
  readonly joinSignInButton: string;
  readonly joinAccept: string;
  readonly joinAccepted: string;
  readonly joinBadLink: string;
  readonly joinOpenTournament: string;
  /** TASK-246: team registration and the roster. */
  readonly teamName: string;
  readonly registerTeam: string;
  readonly rosterHeading: string;
  readonly rosterCounts: string;
  readonly rosterShort: string;
  readonly rosterAccountLabel: string;
  readonly rosterAccountInvalid: string;
  readonly rosterAs: string;
  readonly rosterInvite: string;
  readonly rosterRemove: string;
  readonly rosterJoin: string;
  readonly rosterDecline: string;
  readonly rosterLeave: string;
  readonly role: Readonly<Record<TournamentMemberRole, string>>;
  readonly memberStatus: Readonly<Record<TournamentMemberStatus, string>>;
  readonly volleyballSets: string;
  readonly decidingSet: string;
  readonly setCap: string;
  readonly basketballVariant: Readonly<Record<BasketballVariant, string>>;
  readonly periods: string;
  readonly scoreLimit: string;
  readonly differentialCap: string;
  readonly rosterRule: string;
  readonly perDay: string;
  /** TASK-247: golf and bowling rules, leaderboards and cards. */
  readonly golfRound: string;
  readonly golfCompetitions: string;
  readonly golfAllowances: string;
  readonly golfCountback: string;
  readonly golfIndexEntered: string;
  readonly bowlingSeries: string;
  readonly bowlingScratch: string;
  readonly bowlingHandicap: string;
  readonly bowlingStepladder: string;
  readonly competition: Readonly<Record<GolfCompetition, string>>;
  readonly leaderboardHeading: string;
  readonly leaderboardLoading: string;
  readonly leaderboardFailed: string;
  readonly leaderboardCourse: string;
  readonly leaderboardEnteredNote: string;
  readonly leaderboardStrokes: string;
  readonly leaderboardPoints: string;
  readonly leaderboardThru: string;
  readonly leaderboardCountback: string;
  readonly leaderboardBowling: string;
  readonly leaderboardChampion: string;
  readonly cardHeading: string;
  readonly cardHole: string;
  readonly cardGame: string;
  readonly cardIndex: string;
  readonly cardSource: string;
  readonly cardDate: string;
  readonly cardAverage: string;
  readonly cardAverageGames: string;
  readonly cardIndexNote: string;
  readonly cardSave: string;
  readonly cardSaved: string;
  readonly cardInvalid: string;
  /* TASK-247b (q1408–q1411): a summed team's card, and a golf match-play match's card. */
  readonly cardMemberGame: string;
  /** TASK-247c (q1415): a four-ball side's card, partner by partner. */
  readonly cardPartnerHole: string;
  readonly golfMatchHeading: string;
  readonly golfMatchPlayer: string;
  readonly golfMatchHoles: string;
  readonly golfMatchNotStarted: string;
  readonly golfMatchUp: string;
  readonly golfMatchAllSquare: string;
  readonly golfMatchWon: string;
  readonly golfMatchWonExtra: string;
  readonly golfMatchWonSeed: string;
  readonly golfMatchHalved: string;
  readonly golfMatchSideA: string;
  readonly golfMatchSideB: string;
  /* TASK-247c (q1418): entering a golf match card on the phone. */
  readonly golfMatchSidePlayer: string;
  readonly golfMatchHoleNote: string;
  readonly golfMatchInvalid: string;
  readonly golfMatchStale: string;
  readonly golfMatchReread: string;
  readonly golfMatchSave: string;
  /* TASK-248 (q1402): scores entered on the phone, queued until they reach the API. */
  readonly offlineHeading: string;
  readonly offlineScoresNote: string;
  readonly offlineGame: string;
  readonly offlineSave: string;
  readonly offlineInvalid: string;
  readonly offlineQueued: string;
  readonly offlineSend: string;
  readonly offlineNone: string;
  readonly offlineFull: string;
  readonly offlineResult: {
    readonly applied: string;
    readonly matched: string;
    readonly conflict: string;
    readonly refused: string;
    readonly offline: string;
  };
  /* TASK-248a (q1420, q1423): Swiss standings and rotating-partner rounds on the division card. */
  readonly pairedLoading: string;
  readonly pairedFailed: string;
  readonly swissHeading: string;
  readonly swissRounds: string;
  readonly roundsComplete: string;
  readonly swissRow: string;
  readonly rotatingHeading: string;
  readonly rotatingRounds: string;
  readonly rotatingRound: string;
  readonly rotatingGame: string;
  readonly rotatingScore: string;
  readonly rotatingSitOut: string;
  readonly rotatingRow: string;
  readonly standingWithdrawn: string;
  /* TASK-245b (q1440–q1442): a table tennis team tie, rubber by rubber. */
  readonly tieHeading: string;
  readonly tieSystem: Readonly<Record<TeamTieSystem, string>>;
  readonly tieStopsOnClinch: string;
  readonly tiePlaysAll: string;
  readonly tieStanding: string;
  readonly tieWon: string;
  readonly tieRubber: string;
  readonly tieKind: { readonly singles: string; readonly doubles: string };
  readonly tieRubberWon: string;
  readonly tieStatus: Readonly<Record<TeamRubberStatus, string>>;
  readonly tieSideA: string;
  readonly tieSideB: string;
  readonly tieRecord: string;
  readonly tieGame: string;
  readonly tieInvalid: string;
  readonly tieSave: string;
}

export const TOURNAMENT_COPY: Readonly<Record<TournamentLanguage, TournamentCopy>> = {
  en: {
    listTitle: 'Tournaments',
    listSubtitle: 'Your entries and the invitations waiting for you.',
    entriesHeading: 'Your entries',
    noEntries:
      'You have not entered a tournament yet. Find one below, or open a tournament’s link.',
    organizedHeading: 'You organize',
    organizedNote: 'Run your tournaments from jeiger.com on the web.',
    profileLink: 'Tournaments',
    closed: 'Tournaments are not open here yet.',
    missing: 'This tournament is not open, or no longer exists.',
    detailTitle: 'Tournament',
    rulesHeading: 'Rules',
    rulesPending: 'The rules are fixed when the tournament is published.',
    divisionsHeading: 'Divisions',
    noDivisions: 'No divisions yet.',
    free: 'Free entry',
    fee: 'Entry {price}',
    places: '{taken} of {capacity} places taken',
    waitlisted: '{n} on the waitlist',
    full: 'Full — new entries join the waitlist.',
    register: 'Register',
    registerFor: 'Register for {division}',
    joinWaitlist: 'Join the waitlist',
    choosePartner: 'Choose your partner',
    partnerHint: 'Your partner gets an invitation and must accept it before your entry counts.',
    noFriends: 'Add your partner as a friend first, then choose them here.',
    friendsOff: 'Choosing a partner needs friends, which are not available to you.',
    unnamed: 'A friend',
    sendInvite: 'Register and invite',
    cancel: 'Cancel',
    registered: 'You are registered.',
    yourEntry: 'Your entry',
    invitedBy: '{name} invited you to play doubles.',
    inviteUntil: 'Answer by {when}.',
    offerUntil: 'A place opened up. Take it by {when}.',
    acceptInvite: 'Accept the invitation',
    declineInvite: 'Decline',
    acceptOffer: 'Take the place',
    withdraw: 'Withdraw',
    withdrawConfirm: 'Withdraw from {division}? Your place goes to the next on the waitlist.',
    withdrawYes: 'Yes, withdraw',
    keep: 'Keep my entry',
    drawHeading: 'Draw',
    bracket: 'Bracket',
    pool: 'Pool {letter}',
    round: 'Round {n}',
    final: 'Final',
    semifinal: 'Semifinals',
    quarterfinal: 'Quarterfinals',
    thirdPlace: 'Third place',
    toBeDecided: 'To be decided',
    versus: 'vs',
    winner: 'Winner',
    drawLoading: 'Loading the draw…',
    drawFailed: 'The draw could not be loaded.',
    seed: 'Seed {n}',
    winnerOf: 'Winner of round {round}, match {match}',
    loserOf: 'Loser of round {round}, match {match}',
    winnerOfIn: 'Winner of {bracket} round {round}, match {match}',
    loserOfIn: 'Loser of {bracket} round {round}, match {match}',
    brackets: {
      winners: 'Winners’ bracket',
      losers: 'Losers’ bracket',
      grand_final: 'Grand final',
    },
    sourceBrackets: { winners: 'winners’', losers: 'losers’', grand_final: 'grand final' },
    grandFinal: 'Grand final',
    grandFinalReset: 'Grand final reset',
    winnersFinal: 'Winners’ final',
    losersFinal: 'Losers’ final',
    poolPlace: 'Pool {letter}, place {place}',
    match: 'Match {n}',
    scoring: {
      side_out: 'Side-out scoring',
      rally: 'Rally scoring',
      advantage: 'Advantage scoring',
      no_ad: 'No-ad scoring',
    },
    games: 'Best of {n} games to {points}, win by {by}',
    sets: 'Best of {n} sets of {games} games',
    finalSets: 'Final: best of {n} sets',
    setTiebreak: 'A {points}-point tiebreak at {at}–{at}',
    advantageSet: 'No set tiebreak: a set is won by two games',
    matchTiebreak: 'A {points}-point match tiebreak instead of the deciding set',
    tableTennisGames: 'Best of {n} games to {points}, win by 2',
    singleGame: 'One game to {points}, win by {by}',
    finalGames: 'Final: best of {n}',
    cap: 'Games end at {n} points',
    minutes: 'About {n} minutes a match',
    tournamentStatus: {
      draft: 'Draft',
      published: 'Registration opens soon',
      registration_open: 'Registration open',
      registration_closed: 'Registration closed',
      draw_locked: 'Draw made',
      live: 'In play',
      completed: 'Finished',
      cancelled: 'Cancelled',
      archived: 'Archived',
    },
    admission: {
      pending_partner: 'Waiting for your partner',
      pending_payment: 'Waiting for payment',
      waitlisted: 'On the waitlist',
      offered: 'A place is offered',
      confirmed: 'Confirmed',
      withdrawn: 'Withdrawn',
      disqualified: 'Disqualified',
    },
    entryKind: { singles: 'Singles', doubles: 'Doubles', team: 'Teams' },
    format: {
      round_robin: 'Round robin',
      single_elimination: 'Single elimination',
      pools_knockout: 'Pools, then knockout',
      double_elimination: 'Double elimination',
      aggregate: 'Leaderboard',
      swiss: 'Swiss',
      rotating_partners: 'Rotating partners',
    },
    refusal: {
      not_found: 'This tournament or entry is not available to you.',
      transition: 'That has already changed. Here is where it stands now.',
      registration_closed: 'Registration is not open for this division.',
      already_entered: 'You are already entered in this division.',
      offer_expired: 'The offer lapsed, so this entry was withdrawn.',
      invite_expired: 'This invitation has lapsed.',
      hold_expired: 'The hold on this place lapsed before it was paid.',
      rail_unavailable: 'That way of paying is not offered here.',
      payee_unpayable: 'The organizer cannot take card payments yet.',
      partner_required: 'Choose your doubles partner.',
      partner_invalid: 'That partner cannot be chosen: they may already be entered.',
      team_name_required: 'Name the team to register it.',
      roster_full: 'The roster is full.',
      coaches_full: 'The team has as many coaches as the rules allow.',
      roster_invalid:
        'That person cannot be added: check the account, and that they are not on it already.',
      course_required: 'The organizer has not set the course yet.',
      invalid_scorecard: 'The card does not fit the rules: check every box.',
      scorecard_stale:
        'Somebody saved this card since you opened it. Open the tournament again to see it.',
      tie_rubber_refused:
        'That rubber cannot be recorded now: the tie is already won, the rubber is recorded, or another one comes first.',
      flag: 'Tournaments are not open here yet.',
      geo: 'Tournaments are not available in your region yet.',
      mode: 'Tournaments are not available in this mode.',
      plan: 'Your plan does not include this.',
      role: 'You do not have permission to do that.',
      quota: 'You have reached the limit for now.',
      network: 'You appear to be offline. Try again.',
    },
    unknownProblem: 'That did not work. Try again.',
    browseHeading: 'Open tournaments',
    browseNote: 'Published tournaments, soonest first.',
    browseEmpty: 'No tournaments are open right now.',
    browseFailed: 'The tournaments could not be loaded.',
    sportAll: 'All sports',
    sport: {
      pickleball: 'Pickleball',
      tennis: 'Tennis',
      table_tennis: 'Table tennis',
      volleyball: 'Volleyball',
      basketball: 'Basketball',
      golf: 'Golf',
      bowling: 'Bowling',
    },
    showMore: 'Show more',
    organizedBy: 'Organized by {name}',
    partnerByFriend: 'A friend',
    partnerByEmail: 'By email',
    partnerEmailLabel: 'Your partner’s email',
    partnerEmailHint: 'We email them a link. They sign in to JEIGER and accept it.',
    partnerEmailInvalid: 'Enter a valid email address.',
    invitedByEmail: 'Partner invited by email — waiting for them to accept.',
    shareDue: 'Your share: {amount}',
    payBy: 'Pay by {when}, or the place is released.',
    payOnWeb: 'Pay on jeiger.com',
    payOnWebNote: 'Card payments are taken on the JEIGER website.',
    offlineNote:
      'Pay the organizer directly, as they arranged. They mark your share paid once it arrives.',
    paymentStatus: {
      not_required: 'No payment needed',
      pending: 'Payment due',
      paid: 'Paid',
      refund_pending: 'Refund on its way',
      refunded: 'Refunded',
      failed: 'Not paid',
    },
    joinTitle: 'Tournament invitation',
    joinIntro: 'Somebody invited you to be their doubles partner.',
    joinSignIn: 'Sign in to accept this invitation.',
    joinSignInButton: 'Sign in',
    joinAccept: 'Accept the invitation',
    joinAccepted: 'You are in. Your entry is on the tournament page.',
    joinBadLink: 'This invitation link is not valid.',
    joinOpenTournament: 'Open the tournament',
    teamName: 'Team name',
    registerTeam: 'Register the team',
    rosterHeading: 'Roster',
    rosterCounts: '{players} of {max} players · {coaches} coaches',
    rosterShort: 'The team needs at least {min} players who have said yes to take the court.',
    rosterAccountLabel: 'Their profile link or account id',
    rosterAccountInvalid: 'Paste their profile link.',
    rosterAs: 'As',
    rosterInvite: 'Send invitation',
    rosterRemove: 'Remove {name}',
    rosterJoin: 'Join the team',
    rosterDecline: 'Decline',
    rosterLeave: 'Leave the team',
    role: { captain: 'Captain', partner: 'Partner', player: 'Player', coach: 'Coach' },
    memberStatus: { invited: 'invited', accepted: 'in', declined: 'declined' },
    volleyballSets: 'Best of {n} sets to {points}, win by {by}',
    decidingSet: 'Deciding set to {points}',
    setCap: 'Sets end at {n} points',
    basketballVariant: { five_on_five: 'Five-a-side', three_on_three: '3x3' },
    periods: '{n} × {minutes} minutes',
    scoreLimit: 'First to {n} wins in regular time',
    differentialCap: 'Each game’s margin counts up to {n} points',
    rosterRule: '{min}–{max} players, up to {coaches} coaches',
    perDay: 'At most {n} matches a team in a day',
    golfRound: '{holes} holes · {rounds} round(s)',
    golfCompetitions: 'Competitions: {list}',
    golfAllowances: 'Allowances: net {net}% · Stableford {stableford}%',
    golfCountback: 'Ties: countback on the last {holes} holes',
    golfIndexEntered: 'Each player enters their Handicap Index; JEIGER never issues one',
    bowlingSeries: '{games} games · {rounds} block(s)',
    bowlingScratch: 'Scratch',
    bowlingHandicap: 'Handicap: {percent}% of {basis} minus the average',
    bowlingStepladder: 'Stepladder of the top {n}',
    competition: {
      stroke_gross: 'Gross',
      stroke_net: 'Net',
      stableford: 'Stableford',
      scramble_gross: 'Scramble gross',
      scramble_net: 'Scramble net',
      four_ball_stroke: 'Four-ball stroke play',
    },
    leaderboardHeading: 'Leaderboard',
    leaderboardLoading: 'Reading the leaderboard…',
    leaderboardFailed: 'The leaderboard could not be read just now.',
    leaderboardCourse: '{name}, {tee} tees · par {par}',
    leaderboardEnteredNote: 'Net and Stableford use the Handicap Index each player entered.',
    leaderboardStrokes: '{total} strokes ({toPar})',
    leaderboardPoints: '{total} points',
    leaderboardThru: 'thru {n}',
    leaderboardCountback: 'ahead on the last {n} holes',
    leaderboardBowling: '{total} ({scratch} + {handicap} handicap)',
    leaderboardChampion: 'Champion: {name}',
    cardHeading: 'Your card, round {round}',
    cardHole: 'Hole {n}',
    cardGame: 'Game {n}',
    cardIndex: 'Handicap Index',
    cardSource: 'Issued by',
    cardDate: 'As of (YYYY-MM-DD)',
    cardAverage: 'Average',
    cardAverageGames: 'Games in it',
    cardIndexNote: 'Enter the index as your handicap authority shows it; a plus index is negative.',
    cardSave: 'Save card',
    cardSaved: 'Card saved.',
    cardInvalid: 'Check the boxes: whole numbers only, games from 0 to 300.',
    cardMemberGame: 'Member {member}, game {n}',
    cardPartnerHole: 'Partner {partner}, hole {n}',
    golfMatchHeading: 'Match card',
    golfMatchPlayer: '{name} {n} (gets {strokes})',
    golfMatchHoles: 'Holes: {holes}',
    golfMatchNotStarted: 'No hole has been entered yet.',
    golfMatchUp: '{name} is {up} up through {thru}.',
    golfMatchAllSquare: 'All square through {thru}.',
    golfMatchWon: '{name} won {result}.',
    golfMatchWonExtra: '{name} won at the {hole}th hole.',
    golfMatchWonSeed: 'All square after the round: {name} goes through as the better seed.',
    golfMatchHalved: 'All square after the round; the match goes on to extra holes.',
    golfMatchSideA: 'Side A',
    golfMatchSideB: 'Side B',
    golfMatchSidePlayer: '{name}, player {n}',
    golfMatchHoleNote:
      'Leave a hole empty until it is played; 0 means no score returned (the hole goes to the other side).',
    golfMatchInvalid:
      'Check the boxes: whole numbers for strokes, and each player’s index, source and date (YYYY-MM-DD).',
    golfMatchStale: 'Somebody saved this card since you opened it. Read it again before saving.',
    golfMatchReread: 'Read the card again',
    golfMatchSave: 'Save the card',
    offlineHeading: 'Your scores',
    offlineScoresNote:
      'A score you save is kept on this phone until it reaches the tournament, so you can enter it without a signal.',
    offlineGame: 'Game {n}',
    offlineSave: 'Save score',
    offlineInvalid: 'Enter each game played as two whole numbers.',
    offlineQueued: '{n} saved on this phone, not sent yet.',
    offlineSend: 'Send saved scores',
    offlineNone: 'No match is waiting for your score.',
    offlineFull: 'This phone is holding as many scores as it can. Send them first.',
    offlineResult: {
      applied: 'Sent. The other side is asked to confirm it.',
      matched: 'Already recorded: the same score was there.',
      conflict: 'A different score was recorded first. The organizer will decide.',
      refused: 'Not accepted: {reason}',
      offline: 'No connection. Your score is kept and will be sent later.',
    },
    pairedLoading: 'Reading the standings…',
    pairedFailed: 'The standings could not be read just now.',
    swissHeading: 'Swiss standings',
    swissRounds: 'Round {paired} of {rounds} paired',
    roundsComplete: 'Every round is played.',
    swissRow: '{rank}. {name} · {score} points · Buchholz {buchholz}',
    rotatingHeading: 'Rotating partners',
    rotatingRounds: 'Round {paired} of {rounds} generated',
    rotatingRound: 'Round {n}',
    rotatingGame: '{a} and {b} v {c} and {d}',
    rotatingScore: '{a}–{b}',
    rotatingSitOut: 'Sitting out: {list}',
    rotatingRow: '{rank}. {name} · won {won} of {played} · {difference}',
    standingWithdrawn: 'withdrawn',
    tieHeading: 'Team tie',
    tieSystem: {
      swaythling: 'Swaythling system',
      corbillon: 'Corbillon system',
      doubles_first: 'Doubles-first system',
      best_of_seven: 'Best of 7',
      best_of_nine: 'Best of 9',
    },
    tieStopsOnClinch: 'The first team to win {needed} rubbers wins; the rest are not played.',
    tiePlaysAll: 'Every rubber is played.',
    tieStanding: '{a} {wonA} – {wonB} {b}',
    tieWon: '{name} won the tie {wonA}–{wonB}.',
    tieRubber: '{n}. {a} v {b}',
    tieKind: { singles: 'Singles', doubles: 'Doubles' },
    tieRubberWon: 'Won by {name} ({score})',
    tieStatus: {
      played: 'Played',
      next: 'Next to play',
      pending: 'To play',
      not_played: 'Not played: the tie was already won',
    },
    tieSideA: 'Home team',
    tieSideB: 'Away team',
    tieRecord: 'Rubber {n}: {a} v {b}',
    tieGame: 'Game {n}',
    tieInvalid: 'Enter each game played as two whole numbers.',
    tieSave: 'Save rubber {n}',
  },
  es: {
    listTitle: 'Torneos',
    listSubtitle: 'Tus inscripciones y las invitaciones pendientes.',
    entriesHeading: 'Tus inscripciones',
    noEntries:
      'Todavía no te has inscrito en ningún torneo. Busca uno abajo o abre el enlace de un torneo.',
    organizedHeading: 'Organizas',
    organizedNote: 'Gestiona tus torneos desde jeiger.com en la web.',
    profileLink: 'Torneos',
    closed: 'Los torneos todavía no están disponibles aquí.',
    missing: 'Este torneo no está abierto o ya no existe.',
    detailTitle: 'Torneo',
    rulesHeading: 'Reglas',
    rulesPending: 'Las reglas se fijan cuando se publica el torneo.',
    divisionsHeading: 'Categorías',
    noDivisions: 'Todavía no hay categorías.',
    free: 'Inscripción gratuita',
    fee: 'Inscripción: {price}',
    places: '{taken} de {capacity} plazas ocupadas',
    waitlisted: '{n} en lista de espera',
    full: 'Completo: las nuevas inscripciones pasan a la lista de espera.',
    register: 'Inscribirse',
    registerFor: 'Inscribirse en {division}',
    joinWaitlist: 'Unirse a la lista de espera',
    choosePartner: 'Elige a tu pareja',
    partnerHint: 'Tu pareja recibe una invitación y debe aceptarla para que tu inscripción cuente.',
    noFriends: 'Primero añade a tu pareja como amistad y luego elígela aquí.',
    friendsOff: 'Para elegir pareja necesitas amistades, que no están disponibles para ti.',
    unnamed: 'Una amistad',
    sendInvite: 'Inscribirse e invitar',
    cancel: 'Cancelar',
    registered: 'Ya estás inscrito.',
    yourEntry: 'Tu inscripción',
    invitedBy: '{name} te ha invitado a jugar dobles.',
    inviteUntil: 'Responde antes del {when}.',
    offerUntil: 'Se ha liberado una plaza. Acéptala antes del {when}.',
    acceptInvite: 'Aceptar la invitación',
    declineInvite: 'Rechazar',
    acceptOffer: 'Aceptar la plaza',
    withdraw: 'Retirarse',
    withdrawConfirm:
      '¿Retirarte de {division}? Tu plaza pasará a la siguiente persona de la lista de espera.',
    withdrawYes: 'Sí, retirarme',
    keep: 'Mantener mi inscripción',
    drawHeading: 'Cuadro',
    bracket: 'Eliminatoria',
    pool: 'Grupo {letter}',
    round: 'Ronda {n}',
    final: 'Final',
    semifinal: 'Semifinales',
    quarterfinal: 'Cuartos de final',
    thirdPlace: 'Tercer puesto',
    toBeDecided: 'Por decidir',
    versus: 'contra',
    winner: 'Ganador',
    drawLoading: 'Cargando el cuadro…',
    drawFailed: 'No se ha podido cargar el cuadro.',
    seed: 'Cabeza de serie {n}',
    winnerOf: 'Ganador de la ronda {round}, partido {match}',
    loserOf: 'Perdedor de la ronda {round}, partido {match}',
    winnerOfIn: 'Ganador de la ronda {round} de {bracket}, partido {match}',
    loserOfIn: 'Perdedor de la ronda {round} de {bracket}, partido {match}',
    brackets: {
      winners: 'Cuadro de ganadores',
      losers: 'Cuadro de perdedores',
      grand_final: 'Gran final',
    },
    sourceBrackets: { winners: 'ganadores', losers: 'perdedores', grand_final: 'gran final' },
    grandFinal: 'Gran final',
    grandFinalReset: 'Desempate de la gran final',
    winnersFinal: 'Final de ganadores',
    losersFinal: 'Final de perdedores',
    poolPlace: 'Grupo {letter}, puesto {place}',
    match: 'Partido {n}',
    scoring: {
      side_out: 'Puntuación con saque',
      rally: 'Puntuación rally',
      advantage: 'Con ventaja',
      no_ad: 'Sin ventaja (punto decisivo)',
    },
    games: 'Al mejor de {n} juegos a {points}, con diferencia de {by}',
    sets: 'Al mejor de {n} sets a {games} juegos',
    finalSets: 'Final: al mejor de {n} sets',
    setTiebreak: 'Tie-break a {points} puntos con {at}–{at}',
    advantageSet: 'Sin tie-break: el set se gana por dos juegos',
    matchTiebreak: 'Un super tie-break a {points} puntos en lugar del set decisivo',
    tableTennisGames: 'Al mejor de {n} juegos a {points}, con diferencia de 2',
    singleGame: 'Un juego a {points}, con diferencia de {by}',
    finalGames: 'Final: al mejor de {n}',
    cap: 'Los juegos terminan a {n} puntos',
    minutes: 'Unos {n} minutos por partido',
    tournamentStatus: {
      draft: 'Borrador',
      published: 'La inscripción abre pronto',
      registration_open: 'Inscripción abierta',
      registration_closed: 'Inscripción cerrada',
      draw_locked: 'Cuadro sorteado',
      live: 'En juego',
      completed: 'Terminado',
      cancelled: 'Cancelado',
      archived: 'Archivado',
    },
    admission: {
      pending_partner: 'Esperando a tu pareja',
      pending_payment: 'Pendiente de pago',
      waitlisted: 'En lista de espera',
      offered: 'Tienes una plaza ofrecida',
      confirmed: 'Confirmada',
      withdrawn: 'Retirada',
      disqualified: 'Descalificada',
    },
    entryKind: { singles: 'Individual', doubles: 'Dobles', team: 'Equipos' },
    format: {
      round_robin: 'Todos contra todos',
      single_elimination: 'Eliminación directa',
      pools_knockout: 'Grupos y después eliminatoria',
      double_elimination: 'Doble eliminación',
      aggregate: 'Clasificación',
      swiss: 'Suizo',
      rotating_partners: 'Parejas rotativas',
    },
    refusal: {
      not_found: 'Este torneo o esta inscripción no está disponible para ti.',
      transition: 'Esto ya ha cambiado. Así es como está ahora.',
      registration_closed: 'La inscripción no está abierta en esta categoría.',
      already_entered: 'Ya estás inscrito en esta categoría.',
      offer_expired: 'La oferta ha caducado, así que esta inscripción se ha retirado.',
      invite_expired: 'Esta invitación ha caducado.',
      hold_expired: 'La reserva de esta plaza caducó antes del pago.',
      rail_unavailable: 'Esa forma de pago no está disponible aquí.',
      payee_unpayable: 'La organización todavía no puede cobrar con tarjeta.',
      partner_required: 'Elige a tu pareja de dobles.',
      partner_invalid: 'No puedes elegir a esa pareja: puede que ya esté inscrita.',
      team_name_required: 'Ponle nombre al equipo para inscribirlo.',
      roster_full: 'La plantilla está completa.',
      coaches_full: 'El equipo ya tiene tantos entrenadores como permiten las reglas.',
      roster_invalid:
        'No se puede añadir a esa persona: revisa la cuenta y que no esté ya en ella.',
      course_required: 'El organizador todavía no ha fijado el campo.',
      invalid_scorecard: 'La tarjeta no cumple las reglas: revisa cada casilla.',
      scorecard_stale:
        'Alguien guardó esta tarjeta después de que la abrieras. Vuelve a abrir el torneo para verla.',
      tie_rubber_refused:
        'Ese partido no se puede registrar ahora: la eliminatoria ya está ganada, ya está registrado o va otro antes.',
      flag: 'Los torneos todavía no están disponibles aquí.',
      geo: 'Los torneos todavía no están disponibles en tu región.',
      mode: 'Los torneos no están disponibles en este modo.',
      plan: 'Tu plan no incluye esto.',
      role: 'No tienes permiso para hacer eso.',
      quota: 'Has alcanzado el límite por ahora.',
      network: 'Parece que no tienes conexión. Inténtalo de nuevo.',
    },
    unknownProblem: 'No ha funcionado. Inténtalo de nuevo.',
    browseHeading: 'Torneos abiertos',
    browseNote: 'Torneos publicados, los más próximos primero.',
    browseEmpty: 'Ahora mismo no hay torneos abiertos.',
    browseFailed: 'No se han podido cargar los torneos.',
    sportAll: 'Todos los deportes',
    sport: {
      pickleball: 'Pickleball',
      tennis: 'Tenis',
      table_tennis: 'Tenis de mesa',
      volleyball: 'Voleibol',
      basketball: 'Baloncesto',
      golf: 'Golf',
      bowling: 'Bolos',
    },
    showMore: 'Ver más',
    organizedBy: 'Organiza {name}',
    partnerByFriend: 'Una amistad',
    partnerByEmail: 'Por correo',
    partnerEmailLabel: 'Correo de tu pareja',
    partnerEmailHint: 'Le enviamos un enlace. Inicia sesión en JEIGER y lo acepta.',
    partnerEmailInvalid: 'Escribe un correo electrónico válido.',
    invitedByEmail: 'Pareja invitada por correo: esperando a que acepte.',
    shareDue: 'Tu parte: {amount}',
    payBy: 'Paga antes del {when} o se liberará la plaza.',
    payOnWeb: 'Pagar en jeiger.com',
    payOnWebNote: 'Los pagos con tarjeta se hacen en la web de JEIGER.',
    offlineNote:
      'Paga directamente a la organización, como haya indicado. Marcará tu parte como pagada cuando la reciba.',
    paymentStatus: {
      not_required: 'Sin pago',
      pending: 'Pago pendiente',
      paid: 'Pagado',
      refund_pending: 'Reembolso en camino',
      refunded: 'Reembolsado',
      failed: 'No pagado',
    },
    joinTitle: 'Invitación a un torneo',
    joinIntro: 'Te han invitado a ser su pareja de dobles.',
    joinSignIn: 'Inicia sesión para aceptar esta invitación.',
    joinSignInButton: 'Iniciar sesión',
    joinAccept: 'Aceptar la invitación',
    joinAccepted: 'Ya estás dentro. Tu inscripción está en la página del torneo.',
    joinBadLink: 'Este enlace de invitación no es válido.',
    joinOpenTournament: 'Abrir el torneo',
    teamName: 'Nombre del equipo',
    registerTeam: 'Inscribir el equipo',
    rosterHeading: 'Plantilla',
    rosterCounts: '{players} de {max} jugadores · {coaches} entrenadores',
    rosterShort: 'El equipo necesita al menos {min} jugadores que hayan aceptado para jugar.',
    rosterAccountLabel: 'Su enlace de perfil o id de cuenta',
    rosterAccountInvalid: 'Pega su enlace de perfil.',
    rosterAs: 'Como',
    rosterInvite: 'Enviar invitación',
    rosterRemove: 'Quitar a {name}',
    rosterJoin: 'Unirme al equipo',
    rosterDecline: 'Rechazar',
    rosterLeave: 'Dejar el equipo',
    role: { captain: 'Capitán', partner: 'Pareja', player: 'Jugador', coach: 'Entrenador' },
    memberStatus: { invited: 'invitado', accepted: 'dentro', declined: 'rechazó' },
    volleyballSets: 'Al mejor de {n} sets a {points}, con diferencia de {by}',
    decidingSet: 'Set decisivo a {points}',
    setCap: 'Los sets terminan a {n} puntos',
    basketballVariant: { five_on_five: 'Cinco contra cinco', three_on_three: '3x3' },
    periods: '{n} × {minutes} minutos',
    scoreLimit: 'Gana quien llegue a {n} en el tiempo reglamentario',
    differentialCap: 'El margen de cada partido cuenta hasta {n} puntos',
    rosterRule: 'De {min} a {max} jugadores, hasta {coaches} entrenadores',
    perDay: 'Como máximo {n} partidos por equipo al día',
    golfRound: '{holes} hoyos · {rounds} vuelta(s)',
    golfCompetitions: 'Competiciones: {list}',
    golfAllowances: 'Porcentajes: neto {net}% · Stableford {stableford}%',
    golfCountback: 'Empates: desempate por los últimos {holes} hoyos',
    golfIndexEntered: 'Cada jugador introduce su hándicap; JEIGER nunca emite uno',
    bowlingSeries: '{games} partidas · {rounds} bloque(s)',
    bowlingScratch: 'Sin hándicap',
    bowlingHandicap: 'Hándicap: {percent}% de {basis} menos el promedio',
    bowlingStepladder: 'Escalera de los {n} primeros',
    competition: {
      stroke_gross: 'Bruto',
      stroke_net: 'Neto',
      stableford: 'Stableford',
      scramble_gross: 'Scramble bruto',
      scramble_net: 'Scramble neto',
      four_ball_stroke: 'Fourball por golpes',
    },
    leaderboardHeading: 'Clasificación',
    leaderboardLoading: 'Leyendo la clasificación…',
    leaderboardFailed: 'No se pudo leer la clasificación en este momento.',
    leaderboardCourse: '{name}, salidas {tee} · par {par}',
    leaderboardEnteredNote: 'Neto y Stableford usan el hándicap que introdujo cada jugador.',
    leaderboardStrokes: '{total} golpes ({toPar})',
    leaderboardPoints: '{total} puntos',
    leaderboardThru: '{n} hoyos',
    leaderboardCountback: 'por delante en los últimos {n} hoyos',
    leaderboardBowling: '{total} ({scratch} + {handicap} de hándicap)',
    leaderboardChampion: 'Campeón: {name}',
    cardHeading: 'Tu tarjeta, vuelta {round}',
    cardHole: 'Hoyo {n}',
    cardGame: 'Partida {n}',
    cardIndex: 'Hándicap de juego',
    cardSource: 'Emitido por',
    cardDate: 'Fecha (AAAA-MM-DD)',
    cardAverage: 'Promedio',
    cardAverageGames: 'Partidas',
    cardIndexNote:
      'Introduce el hándicap tal como lo muestra tu federación; un hándicap «plus» es negativo.',
    cardSave: 'Guardar tarjeta',
    cardSaved: 'Tarjeta guardada.',
    cardInvalid: 'Revisa las casillas: solo números enteros, partidas de 0 a 300.',
    cardMemberGame: 'Miembro {member}, partida {n}',
    cardPartnerHole: 'Compañero {partner}, hoyo {n}',
    golfMatchHeading: 'Tarjeta del partido',
    golfMatchPlayer: '{name} {n} (recibe {strokes})',
    golfMatchHoles: 'Hoyos: {holes}',
    golfMatchNotStarted: 'Todavía no se ha anotado ningún hoyo.',
    golfMatchUp: '{name} va {up} arriba tras {thru}.',
    golfMatchAllSquare: 'Empatados tras {thru}.',
    golfMatchWon: '{name} ganó {result}.',
    golfMatchWonExtra: '{name} ganó en el hoyo {hole}.',
    golfMatchWonSeed: 'Empatados al final de la vuelta: {name} pasa como mejor cabeza de serie.',
    golfMatchHalved: 'Empatados al final de la vuelta; el partido sigue en hoyos extra.',
    golfMatchSideA: 'Lado A',
    golfMatchSideB: 'Lado B',
    golfMatchSidePlayer: '{name}, jugador {n}',
    golfMatchHoleNote:
      'Deja un hoyo vacío hasta jugarlo; 0 significa sin resultado (el hoyo es para el otro lado).',
    golfMatchInvalid:
      'Revisa las casillas: números enteros para los golpes, y el hándicap, la fuente y la fecha (AAAA-MM-DD) de cada jugador.',
    golfMatchStale:
      'Alguien guardó esta tarjeta después de que la abrieras. Vuelve a leerla antes de guardar.',
    golfMatchReread: 'Volver a leer la tarjeta',
    golfMatchSave: 'Guardar la tarjeta',
    offlineHeading: 'Tus resultados',
    offlineScoresNote:
      'Un resultado que guardas se queda en este teléfono hasta que llega al torneo, así que puedes introducirlo sin cobertura.',
    offlineGame: 'Juego {n}',
    offlineSave: 'Guardar resultado',
    offlineInvalid: 'Introduce cada juego disputado como dos números enteros.',
    offlineQueued: '{n} guardado(s) en este teléfono, sin enviar todavía.',
    offlineSend: 'Enviar los resultados guardados',
    offlineNone: 'Ningún partido espera tu resultado.',
    offlineFull: 'Este teléfono ya guarda todos los resultados que puede. Envíalos primero.',
    offlineResult: {
      applied: 'Enviado. Se pide al otro lado que lo confirme.',
      matched: 'Ya estaba registrado: era el mismo resultado.',
      conflict: 'Se registró antes un resultado distinto. Decidirá la organización.',
      refused: 'No aceptado: {reason}',
      offline: 'Sin conexión. Tu resultado se guarda y se enviará más tarde.',
    },
    pairedLoading: 'Leyendo la clasificación…',
    pairedFailed: 'No se ha podido leer la clasificación ahora mismo.',
    swissHeading: 'Clasificación del sistema suizo',
    swissRounds: 'Ronda {paired} de {rounds} emparejada',
    roundsComplete: 'Se han jugado todas las rondas.',
    swissRow: '{rank}. {name} · {score} puntos · Buchholz {buchholz}',
    rotatingHeading: 'Parejas rotativas',
    rotatingRounds: 'Ronda {paired} de {rounds} generada',
    rotatingRound: 'Ronda {n}',
    rotatingGame: '{a} y {b} contra {c} y {d}',
    rotatingScore: '{a}–{b}',
    rotatingSitOut: 'Descansan: {list}',
    rotatingRow: '{rank}. {name} · {won} ganados de {played} · {difference}',
    standingWithdrawn: 'retirado',
    tieHeading: 'Eliminatoria por equipos',
    tieSystem: {
      swaythling: 'Sistema Swaythling',
      corbillon: 'Sistema Corbillon',
      doubles_first: 'Sistema de dobles primero',
      best_of_seven: 'Al mejor de 7',
      best_of_nine: 'Al mejor de 9',
    },
    tieStopsOnClinch: 'Gana el primer equipo que gane {needed} partidos; el resto no se juega.',
    tiePlaysAll: 'Se juegan todos los partidos.',
    tieStanding: '{a} {wonA} – {wonB} {b}',
    tieWon: '{name} ganó la eliminatoria {wonA}–{wonB}.',
    tieRubber: '{n}. {a} contra {b}',
    tieKind: { singles: 'Individual', doubles: 'Dobles' },
    tieRubberWon: 'Ganado por {name} ({score})',
    tieStatus: {
      played: 'Jugado',
      next: 'Se juega ahora',
      pending: 'Por jugar',
      not_played: 'No se juega: la eliminatoria ya estaba ganada',
    },
    tieSideA: 'Equipo local',
    tieSideB: 'Equipo visitante',
    tieRecord: 'Partido {n}: {a} contra {b}',
    tieGame: 'Juego {n}',
    tieInvalid: 'Introduce cada juego disputado como dos números enteros.',
    tieSave: 'Guardar el partido {n}',
  },
};

/** The device's language, as far as these words go: `es` or `en`. */
export function tournamentLanguage(locale?: string): TournamentLanguage {
  let tag = locale;
  if (tag === undefined) {
    try {
      tag = new Intl.DateTimeFormat().resolvedOptions().locale;
    } catch {
      tag = 'en';
    }
  }
  return tag.toLowerCase().split('-')[0] === 'es' ? 'es' : 'en';
}

/** The words for this device. */
export function tournamentCopy(locale?: string): TournamentCopy {
  return TOURNAMENT_COPY[tournamentLanguage(locale)];
}

/** `{name}` placeholders → values. A placeholder with no value is left as written. */
export function fill(template: string, values: Readonly<Record<string, string | number>>): string {
  return template.replace(/\{(\w+)\}/gu, (whole, key: string) =>
    key in values ? String(values[key]) : whole,
  );
}

/**
 * The sentence for a refused act: the refusal's own words when it is one a
 * player can meet, otherwise the API's message (or the fallback).
 */
export function tournamentProblemOf(
  refusal: { readonly code: string; readonly message: string },
  copy: TournamentCopy,
): string {
  const known = (TOURNAMENT_PLAYER_REFUSALS as readonly string[]).includes(refusal.code);
  if (known) return copy.refusal[refusal.code as TournamentPlayerRefusal];
  return refusal.message.length > 0 ? refusal.message : copy.unknownProblem;
}

/** The ruleset snapshot as the lines a player reads before entering. */
export function rulesSummary(rules: TournamentRulesetSettings, copy: TournamentCopy): string[] {
  if (rules.sport === 'golf') {
    const lines = [
      fill(copy.golfRound, { holes: rules.holes, rounds: rules.rounds }),
      fill(copy.golfCompetitions, {
        list: rules.competitions.map((competition) => copy.competition[competition]).join(' · '),
      }),
      fill(copy.golfAllowances, {
        net: rules.strokeNetAllowancePercent,
        stableford: rules.stablefordAllowancePercent,
      }),
    ];
    if (rules.countbackHoles.length > 0) {
      lines.push(fill(copy.golfCountback, { holes: rules.countbackHoles.join(', ') }));
    }
    lines.push(copy.golfIndexEntered);
    lines.push(fill(copy.minutes, { n: rules.matchMinutes }));
    return lines;
  }
  if (rules.sport === 'bowling') {
    const lines = [
      fill(copy.bowlingSeries, { games: rules.gamesPerRound, rounds: rules.rounds }),
      rules.scoring === 'scratch'
        ? copy.bowlingScratch
        : fill(copy.bowlingHandicap, {
            percent: rules.handicapPercent,
            basis: rules.handicapBasis,
          }),
    ];
    if (rules.stepladderFinalists !== null) {
      lines.push(fill(copy.bowlingStepladder, { n: rules.stepladderFinalists }));
    }
    lines.push(fill(copy.minutes, { n: rules.matchMinutes }));
    return lines;
  }
  if (rules.sport === 'volleyball' || rules.sport === 'basketball') {
    const lines: string[] = [];
    if (rules.sport === 'volleyball') {
      lines.push(
        fill(copy.volleyballSets, {
          n: rules.setsPerMatch,
          points: rules.pointsPerSet,
          by: rules.winBy,
        }),
      );
      if (rules.setsPerMatch > 1) {
        lines.push(fill(copy.decidingSet, { points: rules.decidingSetPoints }));
      }
      if (rules.finalSetsPerMatch !== null && rules.finalSetsPerMatch !== rules.setsPerMatch) {
        lines.push(fill(copy.finalSets, { n: rules.finalSetsPerMatch }));
      }
      if (rules.pointCap !== null) lines.push(fill(copy.setCap, { n: rules.pointCap }));
    } else {
      lines.push(
        `${copy.basketballVariant[rules.variant]} · ${fill(copy.periods, {
          n: rules.periods,
          minutes: rules.periodMinutes,
        })}`,
      );
      if (rules.scoreLimit !== null) lines.push(fill(copy.scoreLimit, { n: rules.scoreLimit }));
      if (rules.differentialCap !== null) {
        lines.push(fill(copy.differentialCap, { n: rules.differentialCap }));
      }
    }
    lines.push(
      fill(copy.rosterRule, {
        min: rules.rosterMin,
        max: rules.rosterMax,
        coaches: rules.coachesMax,
      }),
    );
    if (rules.maxMatchesPerDay !== null) {
      lines.push(fill(copy.perDay, { n: rules.maxMatchesPerDay }));
    }
    lines.push(fill(copy.minutes, { n: rules.matchMinutes }));
    return lines;
  }
  if (rules.sport === 'tennis') {
    const lines = [
      copy.scoring[rules.scoring],
      fill(copy.sets, { n: rules.setsPerMatch, games: rules.gamesPerSet }),
      rules.tiebreakAt === null
        ? copy.advantageSet
        : fill(copy.setTiebreak, { points: rules.tiebreakPoints, at: rules.tiebreakAt }),
    ];
    if (rules.finalSetsPerMatch !== null && rules.finalSetsPerMatch !== rules.setsPerMatch) {
      lines.push(fill(copy.finalSets, { n: rules.finalSetsPerMatch }));
    }
    if (rules.finalSet === 'match_tiebreak') {
      lines.push(fill(copy.matchTiebreak, { points: rules.matchTiebreakPoints }));
    }
    lines.push(fill(copy.minutes, { n: rules.matchMinutes }));
    return lines;
  }
  if (rules.sport === 'table_tennis') {
    const lines = [
      fill(copy.tableTennisGames, { n: rules.gamesPerMatch, points: rules.pointsToWin }),
    ];
    if (rules.finalGamesPerMatch !== null && rules.finalGamesPerMatch !== rules.gamesPerMatch) {
      lines.push(fill(copy.finalGames, { n: rules.finalGamesPerMatch }));
    }
    lines.push(fill(copy.minutes, { n: rules.matchMinutes }));
    return lines;
  }
  const lines = [
    copy.scoring[rules.scoring],
    fill(rules.gamesPerMatch === 1 ? copy.singleGame : copy.games, {
      n: rules.gamesPerMatch,
      points: rules.pointsToWin,
      by: rules.winBy,
    }),
  ];
  if (rules.finalGamesPerMatch !== null && rules.finalGamesPerMatch !== rules.gamesPerMatch) {
    lines.push(fill(copy.finalGames, { n: rules.finalGamesPerMatch }));
  }
  if (rules.pointCap !== null) lines.push(fill(copy.cap, { n: rules.pointCap }));
  lines.push(fill(copy.minutes, { n: rules.matchMinutes }));
  return lines;
}

/** A bracket round's name, counted from the last: Final, Semifinals, Quarterfinals, then numbers. */
export function roundName(round: number, rounds: number, copy: TournamentCopy): string {
  const fromLast = rounds - round;
  if (fromLast === 0) return copy.final;
  if (fromLast === 1) return copy.semifinal;
  if (fromLast === 2) return copy.quarterfinal;
  return fill(copy.round, { n: round });
}

/**
 * A double elimination's round heading (TASK-245a, q1375): the grand final and
 * its reset by name, each bracket's last round as its final, else "Round n".
 */
export function eliminationRoundName(
  bracket: TournamentMatchBracket,
  round: number,
  fromEnd: number,
  copy: TournamentCopy,
): string {
  if (bracket === 'grand_final') return round === 1 ? copy.grandFinal : copy.grandFinalReset;
  if (fromEnd === 0) return bracket === 'winners' ? copy.winnersFinal : copy.losersFinal;
  return fill(copy.round, { n: round });
}

/** Where an empty side of a match comes from, in words (slots are shown 1-based). */
export function drawSourceWords(source: DrawSource, copy: TournamentCopy): string {
  switch (source.kind) {
    case 'seed':
      return fill(copy.seed, { n: source.seed });
    case 'winner':
    case 'loser': {
      const values = { round: source.round, match: source.slot + 1 };
      if (source.bracket !== undefined) {
        const bracket = copy.sourceBrackets[source.bracket];
        return fill(source.kind === 'winner' ? copy.winnerOfIn : copy.loserOfIn, {
          ...values,
          bracket,
        });
      }
      return fill(source.kind === 'winner' ? copy.winnerOf : copy.loserOf, values);
    }
    case 'pool_place':
      return fill(copy.poolPlace, {
        letter: tournamentPoolLetter(source.pool),
        place: source.place,
      });
  }
}

/** A deadline in the device's own clock: one `format()` call, which Hermes supports. */
export function deadlineLabel(iso: string, language: TournamentLanguage): string {
  return new Intl.DateTimeFormat(language, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(iso));
}

/** The tournament's dates in its own zone: "Sat 12 Dec – Sun 13 Dec". */
export function tournamentDatesLabel(
  startsAt: string,
  endsAt: string,
  timezone: string,
  language: TournamentLanguage,
): string {
  const day = new Intl.DateTimeFormat(language, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: timezone,
  });
  const start = day.format(new Date(startsAt));
  const end = day.format(new Date(endsAt));
  return start === end ? start : `${start} – ${end}`;
}
