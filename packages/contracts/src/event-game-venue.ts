/**
 * TASK-264 (EVT-24, PRD §12 q1486): a game's booking step opens with the units
 * the host already gave on the game form — the courts of a racket game, the
 * lanes and bowlers of a bowling night, the players and tee times of a round.
 *
 * Only keys the venue type asks for are filled, each clamped to that field's
 * own bounds, so the result always passes `venueDetailsProblems` for a count.
 * Saved answers always win: this is the default for an unanswered form only.
 */
import type { GameDetails, GameSport } from './event-occasions.js';
import type { VenueDetails, VenueFieldDef } from './venue-types.js';

/** Golf groups go out four to a tee time. */
const GOLFERS_PER_TEE_TIME = 4;

function clamp(field: VenueFieldDef, value: number): number {
  const min = field.min ?? value;
  const max = field.max ?? value;
  return Math.min(Math.max(Math.round(value), min), max);
}

/** The game's own answer for one venue field, or undefined when it has none. */
function gameAnswer(details: GameDetails, key: string): number | string | boolean | undefined {
  const players = details.playersMax;
  switch (key) {
    case 'courts':
      return details.racket?.courts;
    case 'play':
      // Two players or fewer a court is singles; more is doubles.
      if (details.racket === undefined) return undefined;
      return players <= details.racket.courts * 2 ? 'singles' : 'doubles';
    case 'lanes':
      return details.bowling?.lanes;
    case 'bowlers':
      return details.bowling === undefined ? undefined : players;
    case 'shoe_rentals':
      return details.bowling?.shoes === true ? players : undefined;
    case 'players':
      return details.sport === 'golf' ? players : undefined;
    case 'tee_times':
      return details.sport === 'golf' ? Math.ceil(players / GOLFERS_PER_TEE_TIME) : undefined;
    default:
      return undefined;
  }
}

export function gameVenueDefaults(
  details: GameDetails,
  fields: readonly VenueFieldDef[],
): VenueDetails {
  const out: Record<string, VenueDetails[string]> = {};
  for (const field of fields) {
    const answer = gameAnswer(details, field.key);
    if (answer === undefined) continue;
    if (field.type === 'number' && typeof answer === 'number') {
      out[field.key] = clamp(field, answer);
    } else if (
      field.type === 'single_select' &&
      typeof answer === 'string' &&
      (field.options ?? []).some((option) => option.key === answer)
    ) {
      out[field.key] = answer;
    }
  }
  return out;
}

/**
 * TASK-281 (`EVT-25`): the seeded venue type a game of this sport is played on,
 * so the Game form can draw that offer's availability calendar. `null` for a
 * sport no seeded type hosts (padel, badminton, squash, other).
 */
export const GAME_SPORT_VENUE_TYPE_KEYS: Readonly<Partial<Record<GameSport, string>>> = {
  pickleball: 'pickleball-court',
  tennis: 'tennis-court',
  table_tennis: 'table-tennis',
  basketball: 'basketball-court',
  volleyball: 'volleyball-court',
  soccer: 'soccer-field',
  futsal: 'futsal-court',
  billiards: 'billiards-table',
  bowling: 'bowling-center',
  golf: 'golf-course',
};

export function venueTypeKeyOfSport(sport: GameSport | null | undefined): string | null {
  return sport == null ? null : (GAME_SPORT_VENUE_TYPE_KEYS[sport] ?? null);
}
