/**
 * TASK-251 (PRD §12 q1479) — the Host a Party / Get a Friendly Game Going
 * forms, as data.
 *
 * A form posts flat names (`capacity`, `golf.holes`, `rating.min`); this turns
 * them into the `details` object `PUT /events/:id/occasion` takes, leaving out
 * what was left blank and every sport branch but the chosen one, and reads a
 * saved occasion back into the same names for the edit form. The schema in
 * `@jeiger/contracts` (`EventOccasionWriteSchema`) is the judge; this only
 * shapes, so an error's path (`details.golf.holes` → `golf.holes`) is the name
 * of the box it belongs to.
 */

import {
  parseMajorToMinor,
  sportFamilyOf,
  GameSportSchema,
  type EventOccasion,
  type GameDetails,
  type PartyDetails,
} from '@jeiger/contracts';

/** What a form posted, one value per name. */
export type FormValue = (name: string) => string | undefined;

/** Read a `FormData` as {@link FormValue}: trimmed, blank as absent. */
export function formValues(form: FormData): FormValue {
  return (name) => {
    const value = form.get(name);
    if (typeof value !== 'string') return undefined;
    const trimmed = value.trim();
    return trimmed.length === 0 ? undefined : trimmed;
  };
}

function int(value: string | undefined): number | string | undefined {
  if (value === undefined) return undefined;
  // Left as text when it is not a whole number, so the schema refuses it on its box.
  return /^-?\d+$/u.test(value) ? Number(value) : value;
}

function decimal(value: string | undefined): number | string | undefined {
  if (value === undefined) return undefined;
  return /^-?\d+(?:[.,]\d+)?$/u.test(value) ? Number(value.replace(',', '.')) : value;
}

function money(value: string | undefined, digits: number): number | string | undefined {
  if (value === undefined) return undefined;
  return parseMajorToMinor(value, digits) ?? value;
}

const on = (value: string | undefined): boolean => value === 'on' || value === 'true';

function defined(entries: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(entries).filter(([, value]) => value !== undefined));
}

/** The party form's `details`. */
export function partyDetailsFromForm(get: FormValue, currencyDigits = 2): Record<string, unknown> {
  const payer = get('payer') ?? 'host';
  return defined({
    partyKind: get('partyKind'),
    capacity: int(get('capacity')),
    waitlist: on(get('waitlist')),
    plusOnesPerGuest: int(get('plusOnesPerGuest')) ?? 0,
    plusOneNamesRequired: on(get('plusOneNamesRequired')),
    guestApproval: on(get('guestApproval')),
    allowMaybe: on(get('allowMaybe')),
    guestListVisibility: get('guestListVisibility') ?? 'everyone',
    rsvpCloseHours: int(get('rsvpCloseHours')),
    dressCode: get('dressCode'),
    bringList: (get('bringList') ?? '')
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter((line) => line.length > 0),
    askDietary: on(get('askDietary')),
    payer,
    chipInMinor: payer === 'chip_in' ? money(get('chipIn'), currencyDigits) : undefined,
    reminders: on(get('reminders')),
    note: get('note'),
  });
}

/** The game form's `details`, with only the chosen sport's branch. */
export function gameDetailsFromForm(get: FormValue, currencyDigits = 2): Record<string, unknown> {
  const sport = get('sport');
  const parsedSport = GameSportSchema.safeParse(sport);
  const family = parsedSport.success ? sportFamilyOf(parsedSport.data) : null;
  const ratingSystem = get('rating.system');

  return defined({
    sport,
    sportName: sport === 'other' ? get('sportName') : undefined,
    playersMin: int(get('playersMin')),
    playersMax: int(get('playersMax')),
    skill: get('skill') ?? 'any',
    rating:
      ratingSystem === undefined
        ? undefined
        : defined({
            system: ratingSystem,
            min: decimal(get('rating.min')),
            max: decimal(get('rating.max')),
          }),
    gender: get('gender') ?? 'any',
    ageMin: int(get('ageMin')),
    ageMax: int(get('ageMax')),
    waitlist: on(get('waitlist')),
    hostApproval: on(get('hostApproval')),
    autoCancelHours: int(get('autoCancelHours')),
    withdrawCutoffHours: int(get('withdrawCutoffHours')),
    costPerPlayerMinor: money(get('costPerPlayer'), currencyDigits),
    bring: get('bring'),
    note: get('note'),
    racket:
      family === 'racket'
        ? defined({
            format: get('racket.format') ?? 'doubles',
            partner: get('racket.partner') ?? 'rotate',
            courts: int(get('racket.courts')) ?? 1,
            ballsProvided: on(get('racket.ballsProvided')),
          })
        : undefined,
    team:
      family === 'team'
        ? defined({
            sides: get('team.sides') ?? '5v5',
            courtSize: get('team.courtSize') ?? 'full',
            teams: get('team.teams') ?? 'on_site',
            playTo: int(get('team.playTo')),
          })
        : undefined,
    golf:
      family === 'golf'
        ? defined({
            holes: int(get('golf.holes')) ?? 18,
            format: get('golf.format') ?? 'stroke_net',
            teeTimes: int(get('golf.teeTimes')) ?? 1,
            teeIntervalMin: int(get('golf.teeIntervalMin')) ?? 10,
            groupSize: int(get('golf.groupSize')) ?? 4,
            useHandicaps: on(get('golf.useHandicaps')),
            teeBox: get('golf.teeBox'),
            transport: get('golf.transport') ?? 'either',
            closestToPinHole: int(get('golf.closestToPinHole')),
            longestDriveHole: int(get('golf.longestDriveHole')),
            includesGreenFee: on(get('golf.includesGreenFee')),
            includesCart: on(get('golf.includesCart')),
            includesMeal: on(get('golf.includesMeal')),
          })
        : undefined,
  });
}

/** Either form's `details`, by occasion. */
export function occasionDetailsFromForm(
  occasion: EventOccasion,
  get: FormValue,
  currencyDigits = 2,
): Record<string, unknown> {
  return occasion === 'party'
    ? partyDetailsFromForm(get, currencyDigits)
    : gameDetailsFromForm(get, currencyDigits);
}

/** A field error's path under `details.`, as the box's name. */
export function occasionFieldPath(path: string): string {
  return path.startsWith('details.') ? path.slice('details.'.length) : path;
}

/** A saved party, as the edit form's starting values. */
export type OccasionInitial =
  | { readonly occasion: 'party'; readonly details: PartyDetails }
  | { readonly occasion: 'game'; readonly details: GameDetails };
