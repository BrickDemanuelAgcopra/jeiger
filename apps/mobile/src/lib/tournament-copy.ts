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
 */

import type {
  AdmissionState,
  DrawSource,
  TournamentEntryKind,
  TournamentFormat,
  TournamentRulesetSettings,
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
  'paid_entry_not_available',
  'partner_required',
  'partner_invalid',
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
  readonly paidSoon: string;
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
  readonly poolPlace: string;
  readonly match: string;
  readonly scoring: { readonly side_out: string; readonly rally: string };
  readonly games: string;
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
}

export const TOURNAMENT_COPY: Readonly<Record<TournamentLanguage, TournamentCopy>> = {
  en: {
    listTitle: 'Tournaments',
    listSubtitle: 'Your entries and the invitations waiting for you.',
    entriesHeading: 'Your entries',
    noEntries: 'You have not entered a tournament yet. Open a tournament’s link to register.',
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
    paidSoon: 'Paid entry opens soon. You will be able to register for this division then.',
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
    poolPlace: 'Pool {letter}, place {place}',
    match: 'Match {n}',
    scoring: { side_out: 'Side-out scoring', rally: 'Rally scoring' },
    games: 'Best of {n} games to {points}, win by {by}',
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
    },
    refusal: {
      not_found: 'This tournament or entry is not available to you.',
      transition: 'That has already changed. Here is where it stands now.',
      registration_closed: 'Registration is not open for this division.',
      already_entered: 'You are already entered in this division.',
      offer_expired: 'The offer lapsed, so this entry was withdrawn.',
      invite_expired: 'This invitation has lapsed.',
      paid_entry_not_available:
        'Paid entry opens soon. You will be able to register for this division then.',
      partner_required: 'Choose your doubles partner.',
      partner_invalid: 'That partner cannot be chosen: they may already be entered.',
      flag: 'Tournaments are not open here yet.',
      geo: 'Tournaments are not available in your region yet.',
      mode: 'Tournaments are not available in this mode.',
      plan: 'Your plan does not include this.',
      role: 'You do not have permission to do that.',
      quota: 'You have reached the limit for now.',
      network: 'You appear to be offline. Try again.',
    },
    unknownProblem: 'That did not work. Try again.',
  },
  es: {
    listTitle: 'Torneos',
    listSubtitle: 'Tus inscripciones y las invitaciones pendientes.',
    entriesHeading: 'Tus inscripciones',
    noEntries:
      'Todavía no te has inscrito en ningún torneo. Abre el enlace de un torneo para inscribirte.',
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
    paidSoon:
      'La inscripción de pago se abrirá pronto. Entonces podrás inscribirte en esta categoría.',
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
    poolPlace: 'Grupo {letter}, puesto {place}',
    match: 'Partido {n}',
    scoring: { side_out: 'Puntuación con saque', rally: 'Puntuación rally' },
    games: 'Al mejor de {n} juegos a {points}, con diferencia de {by}',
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
    },
    refusal: {
      not_found: 'Este torneo o esta inscripción no está disponible para ti.',
      transition: 'Esto ya ha cambiado. Así es como está ahora.',
      registration_closed: 'La inscripción no está abierta en esta categoría.',
      already_entered: 'Ya estás inscrito en esta categoría.',
      offer_expired: 'La oferta ha caducado, así que esta inscripción se ha retirado.',
      invite_expired: 'Esta invitación ha caducado.',
      paid_entry_not_available:
        'La inscripción de pago se abrirá pronto. Entonces podrás inscribirte en esta categoría.',
      partner_required: 'Elige a tu pareja de dobles.',
      partner_invalid: 'No puedes elegir a esa pareja: puede que ya esté inscrita.',
      flag: 'Los torneos todavía no están disponibles aquí.',
      geo: 'Los torneos todavía no están disponibles en tu región.',
      mode: 'Los torneos no están disponibles en este modo.',
      plan: 'Tu plan no incluye esto.',
      role: 'No tienes permiso para hacer eso.',
      quota: 'Has alcanzado el límite por ahora.',
      network: 'Parece que no tienes conexión. Inténtalo de nuevo.',
    },
    unknownProblem: 'No ha funcionado. Inténtalo de nuevo.',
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

/** Where an empty side of a match comes from, in words (slots are shown 1-based). */
export function drawSourceWords(source: DrawSource, copy: TournamentCopy): string {
  switch (source.kind) {
    case 'seed':
      return fill(copy.seed, { n: source.seed });
    case 'winner':
      return fill(copy.winnerOf, { round: source.round, match: source.slot + 1 });
    case 'loser':
      return fill(copy.loserOf, { round: source.round, match: source.slot + 1 });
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
