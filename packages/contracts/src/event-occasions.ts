/**
 * Event occasions — TASK-251 (`HOME-3`, `EVT-23`; PRD §12 q1479, owner 2026-12-01).
 *
 * A product card for a venue offers two more ways to start a Meetup beside
 * Create Meetup Event: **Host a Party** at any venue (a restaurant, a hotel, a
 * function room, a rooftop, a court) and **Get a Friendly Game Going** at a
 * sports venue (a court, a club, a golf course, a bowling centre). Each opens
 * its own form whose fields come from what Partiful, Reclub, CourtReserve and
 * golf-outing tools capture (the research is in the TASK-251 record).
 *
 * Both are an ordinary `meetup` event — invitations, RSVPs, cost share,
 * check-in and the venue's own fields keep working — plus the occasion's
 * details, stored beside the event (`event_occasions`, `GET/PUT
 * /events/:id/occasion`), the way `event_venue_setups` stores the venue's.
 *
 * Which entries a card shows is data, not a branch per category:
 * {@link occasionsForVenue} over the card's {@link VenueKind}, which the feed
 * derives from the business's categories (and their ancestors) through the
 * `event.occasion_category_kinds` config map and from the venue types the
 * business offers.
 */

import { z } from 'zod';

import { MinorUnitsSchema } from './primitives.js';

/* ------------------------------------------------------------ venue kinds */

/** The same two kinds `VENUE_TYPE_KINDS` has: hospitality spaces and sport facilities. */
export const VENUE_KINDS = ['hospitality', 'sport'] as const;
export const VenueKindSchema = z.enum(VENUE_KINDS);
export type VenueKind = z.infer<typeof VenueKindSchema>;

export const EVENT_OCCASIONS = ['party', 'game'] as const;
export const EventOccasionSchema = z.enum(EVENT_OCCASIONS);
export type EventOccasion = z.infer<typeof EventOccasionSchema>;

/**
 * The entries a venue's card offers, in menu order (owner, 2026-12-01: a party
 * at every venue, a game at a sports venue only). Not a venue: none.
 */
export function occasionsForVenue(kind: VenueKind | null | undefined): EventOccasion[] {
  if (kind === 'sport') return ['party', 'game'];
  if (kind === 'hospitality') return ['party'];
  return [];
}

/**
 * One kind from everything known about a business: `sport` wins over
 * `hospitality`, because a sports venue offers both entries and a party
 * venue's entry is a subset of them.
 */
export function venueKindOf(kinds: Iterable<VenueKind>): VenueKind | null {
  let found: VenueKind | null = null;
  for (const kind of kinds) {
    if (kind === 'sport') return 'sport';
    found = kind;
  }
  return found;
}

/** `event.occasion_category_kinds`: category slug (any level) → venue kind. */
export const OccasionCategoryKindsSchema = z.record(
  z
    .string()
    .min(1)
    .max(80)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u),
  VenueKindSchema,
);
export type OccasionCategoryKinds = z.infer<typeof OccasionCategoryKindsSchema>;

/**
 * The launch map: the venue roots TASK-195b made, restaurants under Food &
 * Drink, and the golf and bowling kinds. A business filed under a kind is
 * matched through its ancestors, so the roots cover every kind beneath them.
 */
export const OCCASION_CATEGORY_KINDS_DEFAULT: OccasionCategoryKinds = {
  'events-venues': 'hospitality',
  'hotels-lodging': 'hospitality',
  restaurants: 'hospitality',
  'sports-recreation': 'sport',
  'golf-courses': 'sport',
  'bowling-alleys': 'sport',
};

/** The kinds a business's category slugs (each with its ancestors) map to. */
export function venueKindsFromSlugs(
  slugs: Iterable<string>,
  map: OccasionCategoryKinds,
): VenueKind[] {
  const kinds = new Set<VenueKind>();
  for (const slug of slugs) {
    const kind = map[slug];
    if (kind !== undefined) kinds.add(kind);
  }
  return [...kinds];
}

/* ------------------------------------------------------------------ party */

export const PARTY_KINDS = [
  'birthday',
  'anniversary',
  'graduation',
  'holiday',
  'bachelor',
  'shower',
  'reunion',
  'work',
  'dinner',
  'just_because',
  'other',
] as const;
export const PartyKindSchema = z.enum(PARTY_KINDS);
export type PartyKind = z.infer<typeof PartyKindSchema>;

/** Partiful's Display + Privacy choice: the list, its count only, or neither. */
export const GUEST_LIST_VISIBILITIES = ['everyone', 'count_only', 'hidden'] as const;
export const GuestListVisibilitySchema = z.enum(GUEST_LIST_VISIBILITIES);

/** Who covers the bill. The money itself is the event's cost share (`CS-*`), set after. */
export const PARTY_PAYERS = ['host', 'split', 'chip_in'] as const;
export const PartyPayerSchema = z.enum(PARTY_PAYERS);

export const OCCASION_TEXT_MAX = 500;
/** TASK-260: the friends a going guest may invite when the party says nothing (Partiful's 15). */
export const GUEST_INVITES_DEFAULT = 15;
export const BRING_ITEMS_MAX = 20;

const shortText = (max: number) => z.string().trim().min(1).max(max);

export const PartyDetailsSchema = z
  .object({
    partyKind: PartyKindSchema,
    /** Most guests, plus-ones included; absent = no cap. */
    capacity: z.int().min(2).max(5_000).optional(),
    /** Over capacity, further guests join a waitlist instead of being refused. */
    waitlist: z.boolean(),
    plusOnesPerGuest: z.int().min(0).max(10),
    plusOneNamesRequired: z.boolean(),
    /** The host approves each RSVP. */
    guestApproval: z.boolean(),
    /** Offer "Maybe" beside Going and Can't go. */
    allowMaybe: z.boolean(),
    guestListVisibility: GuestListVisibilitySchema,
    /** RSVPs close this many hours before the start; absent = until the start. */
    rsvpCloseHours: z.int().min(1).max(720).optional(),
    /**
     * TASK-260 (q1486, Partiful and Luma): the street address is shown only to
     * guests who said Going (and the hosts), not to a Maybe. Absent: as before.
     */
    addressGoingOnly: z.boolean().optional(),
    /**
     * TASK-260 (Partiful's "guests can invite mutuals"): a going guest may invite
     * friends by email, up to `guestInviteMax` each (15 when unsaid).
     */
    guestsCanInvite: z.boolean().optional(),
    guestInviteMax: z.int().min(1).max(50).optional(),
    dressCode: shortText(120).optional(),
    /** "What to bring" — potluck dishes, a gift, a swimsuit. */
    bringList: z.array(shortText(80)).max(BRING_ITEMS_MAX),
    /** Ask each guest about dietary needs when they RSVP. */
    askDietary: z.boolean(),
    payer: PartyPayerSchema,
    /** `chip_in` only: the suggested amount per guest, in the event's currency. */
    chipInMinor: MinorUnitsSchema.optional(),
    reminders: z.boolean(),
    note: shortText(OCCASION_TEXT_MAX).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.payer !== 'chip_in' && value.chipInMinor !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['chipInMinor'],
        message: 'Only a chip-in has an amount per guest.',
      });
    }
    if (value.plusOnesPerGuest === 0 && value.plusOneNamesRequired) {
      ctx.addIssue({
        code: 'custom',
        path: ['plusOneNamesRequired'],
        message: 'Plus-one names need plus-ones.',
      });
    }
    if (value.capacity === undefined && value.waitlist) {
      ctx.addIssue({ code: 'custom', path: ['waitlist'], message: 'A waitlist needs a capacity.' });
    }
  });
export type PartyDetails = z.infer<typeof PartyDetailsSchema>;

/* ------------------------------------------------------------------- game */

/** The sports a friendly game is for, grouped by the form branch each takes. */
export const RACKET_SPORTS = [
  'pickleball',
  'tennis',
  'padel',
  'badminton',
  'squash',
  'table_tennis',
] as const;
export const TEAM_SPORTS = ['basketball', 'volleyball', 'soccer', 'futsal'] as const;
export const OTHER_SPORTS = ['bowling', 'billiards', 'other'] as const;
export const GAME_SPORTS = [...RACKET_SPORTS, ...TEAM_SPORTS, 'golf', ...OTHER_SPORTS] as const;
export const GameSportSchema = z.enum(GAME_SPORTS);
export type GameSport = z.infer<typeof GameSportSchema>;

export type SportFamily = 'racket' | 'team' | 'golf' | 'bowling' | 'other';

export function sportFamilyOf(sport: GameSport): SportFamily {
  if ((RACKET_SPORTS as readonly string[]).includes(sport)) return 'racket';
  if ((TEAM_SPORTS as readonly string[]).includes(sport)) return 'team';
  if (sport === 'golf') return 'golf';
  // TASK-261 (q1486): bowling has its own branch (lanes, games, shoes, format).
  if (sport === 'bowling') return 'bowling';
  return 'other';
}

/**
 * The sport a venue's category (or venue type) suggests, so the form opens on
 * it. Category kinds and venue-type keys both read, the first match wins.
 */
const SPORT_HINTS: Readonly<Record<string, GameSport>> = {
  'pickleball-courts': 'pickleball',
  'pickleball-court': 'pickleball',
  'tennis-courts': 'tennis',
  'tennis-court': 'tennis',
  'basketball-courts': 'basketball',
  'basketball-court': 'basketball',
  'volleyball-court': 'volleyball',
  'table-tennis': 'table_tennis',
  'soccer-field': 'soccer',
  'futsal-court': 'futsal',
  'billiards-table': 'billiards',
  'golf-courses': 'golf',
  'golf-course': 'golf',
  'bowling-alleys': 'bowling',
  'bowling-center': 'bowling',
};

export function sportHintOf(slugs: Iterable<string>): GameSport | null {
  for (const slug of slugs) {
    const sport = SPORT_HINTS[slug];
    if (sport !== undefined) return sport;
  }
  return null;
}

export const GAME_SKILLS = ['any', 'beginner', 'intermediate', 'advanced', 'competitive'] as const;
export const GameSkillSchema = z.enum(GAME_SKILLS);

/** DUPR (pickleball), NTRP (tennis), UTR, or a golf handicap index. */
export const RATING_SYSTEMS = ['dupr', 'ntrp', 'utr', 'handicap'] as const;
export const RatingSystemSchema = z.enum(RATING_SYSTEMS);
export type RatingSystem = z.infer<typeof RatingSystemSchema>;

/** Each scale's bounds: a range outside them is a typo, not a rating. */
export const RATING_BOUNDS: Readonly<Record<RatingSystem, readonly [number, number]>> = {
  dupr: [2, 8],
  ntrp: [1, 7],
  utr: [1, 16.5],
  handicap: [-10, 54],
};

export const GAME_GENDERS = ['any', 'men', 'women', 'mixed'] as const;
export const GameGenderSchema = z.enum(GAME_GENDERS);

export const RACKET_FORMATS = [
  'singles',
  'doubles',
  'mixed_doubles',
  'open_play',
  'round_robin',
  'americano',
  // TASK-261 (q1486, after Reclub and Pickleheads): rotating-partner socials.
  'mexicano',
  'king_of_court',
] as const;
/** TASK-261: rally scoring (every rally scores) or side-out (only the server scores). */
export const RACKET_SCORING = ['rally', 'side_out'] as const;
export const RACKET_PARTNERS = ['bring_own', 'rotate', 'assigned'] as const;

export const RacketSetupSchema = z
  .object({
    format: z.enum(RACKET_FORMATS),
    partner: z.enum(RACKET_PARTNERS),
    courts: z.int().min(1).max(50),
    ballsProvided: z.boolean(),
    scoring: z.enum(RACKET_SCORING).optional(),
  })
  .strict();
export type RacketSetup = z.infer<typeof RacketSetupSchema>;

export const TEAM_SIDES = ['2v2', '3v3', '4v4', '5v5', '6v6', '7v7', '11v11'] as const;
export const TEAM_COURT_SIZES = ['half', 'full'] as const;
export const TEAM_PICKS = ['on_site', 'preset'] as const;

export const TeamSetupSchema = z
  .object({
    sides: z.enum(TEAM_SIDES),
    courtSize: z.enum(TEAM_COURT_SIZES),
    teams: z.enum(TEAM_PICKS),
    /** Games run to this many points; absent = timed or open. */
    playTo: z.int().min(1).max(200).optional(),
  })
  .strict();
export type TeamSetup = z.infer<typeof TeamSetupSchema>;

/**
 * Golf formats, from Golf Genius's popular list. Handicap allowances follow
 * the USGA's recommendations (100% individual stroke play, 85% four-ball
 * stroke play, 90% four-ball match play); scramble allowances vary by team
 * size, so the group agrees them on the day.
 */
export const GAME_GOLF_FORMATS = [
  'stroke_gross',
  'stroke_net',
  'stableford',
  'scramble',
  'best_ball',
  'match_play',
  'skins',
  // TASK-261 (q1486, after 18Birdies and TheGrint): front nine, back nine, overall.
  'nassau',
] as const;
export const GOLF_TRANSPORT = ['cart', 'walking', 'either'] as const;

export const GolfSetupSchema = z
  .object({
    holes: z.union([z.literal(9), z.literal(18)]),
    format: z.enum(GAME_GOLF_FORMATS),
    /** First tee time is the event's start; groups go off `teeIntervalMin` apart. */
    teeTimes: z.int().min(1).max(30),
    teeIntervalMin: z.int().min(6).max(20),
    groupSize: z.int().min(2).max(4),
    useHandicaps: z.boolean(),
    teeBox: shortText(40).optional(),
    transport: z.enum(GOLF_TRANSPORT),
    /** TASK-261 (GolfNow): a group short of four may be paired with other golfers. */
    pairWithStrangers: z.boolean().optional(),
    /** Side contests: the hole each is played on (a par 3 for the pin, a long hole for the drive). */
    closestToPinHole: z.int().min(1).max(18).optional(),
    longestDriveHole: z.int().min(1).max(18).optional(),
    /** What the fee per player covers. */
    includesGreenFee: z.boolean(),
    includesCart: z.boolean(),
    includesMeal: z.boolean(),
  })
  .strict()
  .superRefine((value, ctx) => {
    for (const key of ['closestToPinHole', 'longestDriveHole'] as const) {
      const hole = value[key];
      if (hole !== undefined && hole > value.holes) {
        ctx.addIssue({
          code: 'custom',
          path: [key],
          message: `Pick a hole from 1 to ${value.holes}.`,
        });
      }
    }
  });
export type GolfSetup = z.infer<typeof GolfSetupSchema>;

/**
 * TASK-261 (q1486, after Bowlero, Round1, AlleyTrak and USBC): lanes, up to six
 * bowlers a lane, a number of games or an hourly booking, shoe rental, the
 * format, and an optional handicap — (basis − average) × percentage, the USBC
 * way (100% of 220 when nobody says otherwise).
 */
export const BOWLING_FORMATS = ['standard', 'no_tap', 'baker'] as const;
export const BOWLING_LENGTHS = ['games', 'hours'] as const;

export const BowlingSetupSchema = z
  .object({
    lanes: z.int().min(1).max(50),
    perLane: z.int().min(1).max(6),
    length: z.enum(BOWLING_LENGTHS),
    games: z.int().min(1).max(10).optional(),
    hours: z.int().min(1).max(6).optional(),
    shoes: z.boolean(),
    format: z.enum(BOWLING_FORMATS),
    handicap: z
      .object({ basis: z.int().min(150).max(300), pct: z.int().min(0).max(100) })
      .strict()
      .optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.length === 'games' && value.games === undefined) {
      ctx.addIssue({ code: 'custom', path: ['games'], message: 'Say how many games.' });
    }
    if (value.length === 'hours' && value.hours === undefined) {
      ctx.addIssue({ code: 'custom', path: ['hours'], message: 'Say how many hours.' });
    }
  });
export type BowlingSetup = z.infer<typeof BowlingSetupSchema>;

export const GameDetailsSchema = z
  .object({
    sport: GameSportSchema,
    /** Required for `other`: "Spikeball", "Ultimate". */
    sportName: shortText(60).optional(),
    playersMin: z.int().min(2).max(500),
    playersMax: z.int().min(2).max(500),
    skill: GameSkillSchema,
    /**
     * TASK-261 (q1486, Playtomic's rule): only a competitive game's confirmed
     * result moves a rating (TASK-262b). Absent: friendly.
     */
    competitive: z.boolean().optional(),
    rating: z
      .object({
        system: RatingSystemSchema,
        min: z.number().optional(),
        max: z.number().optional(),
      })
      .strict()
      .optional(),
    gender: GameGenderSchema,
    ageMin: z.int().min(13).max(99).optional(),
    ageMax: z.int().min(13).max(99).optional(),
    waitlist: z.boolean(),
    hostApproval: z.boolean(),
    /** Called off when fewer than `playersMin` are in this many hours before the start. */
    autoCancelHours: z.int().min(1).max(168).optional(),
    /** Players may drop out until this many hours before the start. */
    withdrawCutoffHours: z.int().min(0).max(168).optional(),
    /** Court or green fee per player, in the event's currency. */
    costPerPlayerMinor: MinorUnitsSchema.optional(),
    /** Bring your own paddle, a white and a dark shirt… */
    bring: shortText(200).optional(),
    note: shortText(OCCASION_TEXT_MAX).optional(),
    racket: RacketSetupSchema.optional(),
    team: TeamSetupSchema.optional(),
    golf: GolfSetupSchema.optional(),
    bowling: BowlingSetupSchema.optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.playersMin > value.playersMax) {
      ctx.addIssue({
        code: 'custom',
        path: ['playersMax'],
        message: 'The most players is below the fewest.',
      });
    }
    if (value.ageMin !== undefined && value.ageMax !== undefined && value.ageMin > value.ageMax) {
      ctx.addIssue({
        code: 'custom',
        path: ['ageMax'],
        message: 'The oldest age is below the youngest.',
      });
    }
    if (value.sport === 'other' && value.sportName === undefined) {
      ctx.addIssue({ code: 'custom', path: ['sportName'], message: 'Name the sport.' });
    }
    if (value.rating !== undefined) {
      const [low, high] = RATING_BOUNDS[value.rating.system];
      for (const key of ['min', 'max'] as const) {
        const rating = value.rating[key];
        if (rating !== undefined && (rating < low || rating > high)) {
          ctx.addIssue({
            code: 'custom',
            path: ['rating', key],
            message: `Use a rating from ${low} to ${high}.`,
          });
        }
      }
      const { min, max } = value.rating;
      if (min !== undefined && max !== undefined && min > max) {
        ctx.addIssue({
          code: 'custom',
          path: ['rating', 'max'],
          message: 'The top rating is below the lowest.',
        });
      }
    }
    // The branch the sport takes is present, and no other.
    const family = sportFamilyOf(value.sport);
    const branches = {
      racket: value.racket,
      team: value.team,
      golf: value.golf,
      bowling: value.bowling,
    } as const;
    for (const [branch, setup] of Object.entries(branches)) {
      // A bowling game saved before TASK-261 has no branch, and still reads.
      if (branch === family && setup === undefined && branch !== 'bowling') {
        ctx.addIssue({
          code: 'custom',
          path: [branch],
          message: 'Fill in how the game is played.',
        });
      }
      if (branch !== family && setup !== undefined) {
        ctx.addIssue({ code: 'custom', path: [branch], message: `Not a ${branch} game.` });
      }
    }
  });
export type GameDetails = z.infer<typeof GameDetailsSchema>;

/* ------------------------------------------------------------------ wire */

/** `PUT /events/:id/occasion`. */
export const EventOccasionWriteSchema = z.discriminatedUnion('occasion', [
  z.object({ occasion: z.literal('party'), details: PartyDetailsSchema }).strict(),
  z.object({ occasion: z.literal('game'), details: GameDetailsSchema }).strict(),
]);
export type EventOccasionWrite = z.infer<typeof EventOccasionWriteSchema>;

/** `GET /events/:id/occasion`: the saved occasion, or `null` for an event without one. */
export const EventOccasionViewSchema = z
  .object({
    occasion: z
      .discriminatedUnion('occasion', [
        z.object({ occasion: z.literal('party'), details: PartyDetailsSchema }).strict(),
        z.object({ occasion: z.literal('game'), details: GameDetailsSchema }).strict(),
      ])
      .nullable(),
  })
  .strict();
export type EventOccasionView = z.infer<typeof EventOccasionViewSchema>;

/* ------------------------------------------------------------ enforcement */

/**
 * TASK-251b (owner 2026-12-02, PRD §12 q1479): how many people the host may
 * invite. A Meetup is attended by its invited participants (it takes no RSVPs),
 * so the party's most guests and the game's most players bound that list; the
 * host is one of them. `null`: no limit beyond the platform's own.
 */
export function occasionInviteLimit(occasion: EventOccasionWrite): number | null {
  const most =
    occasion.occasion === 'party' ? occasion.details.capacity : occasion.details.playersMax;
  return most === undefined ? null : Math.max(0, most - 1);
}

/** Every millisecond in an hour. */
const HOUR_MS = 3_600_000;

/**
 * TASK-251b: is this game to be called off now? Only a game that set a call-off
 * window, only inside it (from `autoCancelHours` before the start until the
 * start), and only while fewer than its fewest players — the host plus every
 * participant who accepted — are in.
 */
export function gameCallOffDue(input: {
  readonly details: GameDetails;
  readonly startsAt: Date;
  readonly now: Date;
  readonly accepted: number;
}): boolean {
  const hours = input.details.autoCancelHours;
  if (hours === undefined) return false;
  const start = input.startsAt.getTime();
  const now = input.now.getTime();
  if (now >= start || now < start - hours * HOUR_MS) return false;
  return input.accepted + 1 < input.details.playersMin;
}
