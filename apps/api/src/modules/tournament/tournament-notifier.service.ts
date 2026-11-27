/**
 * What `modules/tournament` tells people (`TRN-9`; TASK-244i, PRD §12 q1368).
 *
 * A service decides **inside** its transaction what happened — an entry
 * confirmed, a place held for payment, a waitlist offer, a partner invited, a
 * draw locked, a tournament called off, a fee bill spent — as a list of
 * {@link TournamentNotice}s, and hands the list here **after the commit**. So a
 * rolled-back request tells nobody, and a notice reads the rows as they were
 * committed.
 *
 * Every trigger carries an idempotency key built from what it is about (the
 * entry, the share, the member, the tournament, the bill — and the deadline
 * where a later one is a new notice), so a retried request, the sweep and a
 * redelivered payment event enqueue it once (`NotificationsService.trigger`:
 * the key is the BullMQ job id).
 *
 * A failure to enqueue is logged and swallowed: the act it reports already
 * happened, and refusing the response would make a client retry something done.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import { currencyExponent } from '@jeiger/contracts';

import { ConfigStore } from '../config/config-store.service.js';
import { NotificationsService } from '../notification/notifications.service.js';
import { PROFILE_NAMES, type ProfileNameLookup } from '../profile/directory/profile-names.port.js';
import { TournamentStore, type MemberRow, type TournamentRow } from './tournament.store.js';
import {
  TournamentMatchStore,
  type MatchPartnerRow,
  type ScoredMatchRow,
} from './tournament-match.store.js';

/** TASK-244d: how a result became final. */
export type FinalHow = 'confirmed' | 'auto_confirmed' | 'ruled' | 'corrected';

/** TASK-244d: a final or reported score as a person reads it ("11–7, 9–11, 11–5"). */
export function scoreText(
  games: readonly { readonly a: number; readonly b: number }[],
  outcome: string | null,
): string {
  const played = games.map((game) => `${String(game.a)}–${String(game.b)}`).join(', ');
  if (outcome === null || outcome === 'played') return played;
  return played === '' ? outcome : `${played} (${outcome})`;
}

/** TASK-244d: how a result became final, in the words the notice uses. */
const HOW_FINAL: Readonly<Record<FinalHow, string>> = {
  confirmed: 'Confirmed by both sides.',
  auto_confirmed: 'Nobody answered in time, so the reported score stands.',
  ruled: 'Decided by the tournament director.',
  corrected: 'Corrected by the tournament director.',
};

type MatchNotice = Extract<
  TournamentNotice,
  {
    readonly kind:
      'result_to_confirm' | 'result_disputed' | 'result_final' | 'match_scheduled' | 'match_called';
  }
>;

function isMatchNotice(notice: TournamentNotice): notice is MatchNotice {
  return (
    notice.kind === 'result_to_confirm' ||
    notice.kind === 'result_disputed' ||
    notice.kind === 'result_final' ||
    notice.kind === 'match_scheduled' ||
    notice.kind === 'match_called'
  );
}

export type TournamentNotice =
  | { readonly kind: 'entry_confirmed'; readonly tournamentId: string; readonly entryId: string }
  | { readonly kind: 'payment_due'; readonly tournamentId: string; readonly entryId: string }
  | { readonly kind: 'waitlist_offer'; readonly tournamentId: string; readonly entryId: string }
  | {
      readonly kind: 'partner_invited';
      readonly tournamentId: string;
      readonly entryId: string;
      readonly memberId: string;
    }
  | {
      readonly kind: 'partner_invited_email';
      readonly tournamentId: string;
      readonly entryId: string;
      readonly memberId: string;
      /** The address as typed; it lives only in this request and the sealed column. */
      readonly email: string;
      /** The token itself; only its hash is stored. */
      readonly token: string;
    }
  | { readonly kind: 'draw_published'; readonly tournamentId: string }
  | {
      readonly kind: 'cancelled';
      readonly tournamentId: string;
      readonly reason: string | null;
      /** Whether any paid share was decided for a refund. */
      readonly refunded: boolean;
    }
  /* TASK-244d (q1370): a match's notices, keyed on the result row or schedule version. */
  | {
      readonly kind: 'result_to_confirm';
      readonly tournamentId: string;
      readonly matchId: string;
      readonly resultId: string;
    }
  | {
      readonly kind: 'result_disputed';
      readonly tournamentId: string;
      readonly matchId: string;
      readonly resultId: string;
      readonly reason: string | null;
    }
  | {
      readonly kind: 'result_final';
      readonly tournamentId: string;
      readonly matchId: string;
      readonly resultId: string;
      readonly how: FinalHow;
    }
  | {
      readonly kind: 'match_scheduled';
      readonly tournamentId: string;
      readonly matchId: string;
      readonly scheduleVersion: number;
    }
  | { readonly kind: 'match_called'; readonly tournamentId: string; readonly matchId: string }
  | {
      readonly kind: 'fee_bill_failed';
      readonly billId: string;
      readonly tournamentId: string;
      readonly tournamentTitle: string;
      readonly organizerUserId: string | null;
      readonly amountMinor: number;
      readonly currency: string;
    };

/** Entries whose players hear that the draw is out or the tournament is off. */
const STANDING = new Set([
  'pending_partner',
  'pending_payment',
  'waitlisted',
  'offered',
  'confirmed',
]);

const FALLBACK_CAPTAIN = 'A player';

/** Minor units as a price a person reads ("$25.00", "¥1,500"). */
export function amountText(minor: number, currency: string): string {
  const exponent = currencyExponent(currency);
  return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(
    minor / 10 ** exponent,
  );
}

/** An instant as a person in the tournament's timezone reads it. */
export function instantText(at: Date, timezone: string): string {
  try {
    return new Intl.DateTimeFormat('en-US', {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: timezone,
    }).format(at);
  } catch {
    return at.toISOString();
  }
}

/** The emailed invitation's link: `/tournaments/<id>/join?t=<token>` on the web origin. */
export function joinUrlFor(webBaseUrl: string, tournamentId: string, token: string): string {
  const url = new URL(`/tournaments/${encodeURIComponent(tournamentId)}/join`, webBaseUrl);
  url.searchParams.set('t', token);
  return url.toString();
}

@Injectable()
export class TournamentNotifier {
  private readonly logger = new Logger(TournamentNotifier.name);

  constructor(
    private readonly store: TournamentStore,
    private readonly notifications: NotificationsService,
    private readonly config: ConfigStore,
    @Inject(PROFILE_NAMES) private readonly names: ProfileNameLookup,
    private readonly matches: TournamentMatchStore,
  ) {}

  /** Send each notice; never throws. Call after the transaction that decided them committed. */
  async send(notices: readonly TournamentNotice[]): Promise<void> {
    for (const notice of notices) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- a handful, in the order decided
        await this.one(notice);
      } catch (error) {
        this.logger.error(
          `tournament notice ${notice.kind} not enqueued: ` +
            (error instanceof Error ? error.message : 'unknown error'),
        );
      }
    }
  }

  private async one(notice: TournamentNotice): Promise<void> {
    if (notice.kind === 'fee_bill_failed') {
      await this.feeBillFailed(notice);
      return;
    }
    const db = this.store.pool;
    const tournament = await this.store.tournamentById(db, notice.tournamentId);
    if (tournament === null) return;
    const base = await this.config.get('notification.web_base_url', {});
    const tournamentUrl = new URL(
      `/tournaments/${encodeURIComponent(tournament.id)}`,
      base,
    ).toString();
    const common = {
      tournamentId: tournament.id,
      tournamentTitle: tournament.title,
      tournamentUrl,
    };

    if (isMatchNotice(notice)) {
      await this.matchNotice(notice, tournament, tournamentUrl);
      return;
    }

    if (notice.kind === 'draw_published' || notice.kind === 'cancelled') {
      const userIds = await this.playersOf(tournament);
      if (userIds.length === 0) return;
      if (notice.kind === 'draw_published') {
        await this.notifications.trigger({
          templateKey: 'events.tournament_draw_published',
          recipients: userIds.map((userId) => ({ userId })),
          variables: common,
          idempotencyKey: `tournament-draw:${tournament.id}`,
          correlationId: tournament.id,
        });
        return;
      }
      await this.notifications.trigger({
        templateKey: 'events.tournament_cancelled',
        recipients: userIds.map((userId) => ({ userId })),
        variables: {
          ...common,
          reason: notice.reason ?? '',
          refundNote: notice.refunded
            ? 'Paid entry fees are refunded in full.'
            : 'Nothing was charged for your entry.',
        },
        idempotencyKey: `tournament-cancelled:${tournament.id}`,
        correlationId: tournament.id,
      });
      return;
    }

    const entry = await this.store.entryInTournament(db, tournament.id, notice.entryId);
    if (entry === null) return;
    const division = await this.store.divisionById(db, tournament.id, entry.divisionId);
    if (division === null) return;
    const members = await this.store.membersOf(db, [entry.id]);
    const withDivision = { ...common, divisionName: division.name };

    switch (notice.kind) {
      case 'entry_confirmed': {
        const userIds = acceptedUsers(members);
        if (userIds.length === 0) return;
        await this.notifications.trigger({
          templateKey: 'events.tournament_entry_confirmed',
          recipients: userIds.map((userId) => ({ userId })),
          variables: withDivision,
          idempotencyKey: `tournament-confirmed:${entry.id}`,
          correlationId: tournament.id,
        });
        return;
      }
      case 'payment_due': {
        if (entry.admission !== 'pending_payment' || entry.paymentDueAt === null) return;
        const dueAt = instantText(entry.paymentDueAt, tournament.timezone);
        for (const share of await this.store.paymentsOf(db, [entry.id])) {
          if (share.status !== 'pending' || share.payerUserId === null) continue;
          // oxlint-disable-next-line no-await-in-loop -- one or two shares, each its own amount
          await this.notifications.trigger({
            templateKey: 'events.tournament_payment_due',
            recipients: [{ userId: share.payerUserId }],
            variables: {
              ...withDivision,
              amount: amountText(share.amountMinor, share.currency),
              dueAt,
            },
            idempotencyKey: `tournament-payment-due:${share.id}`,
            correlationId: tournament.id,
          });
        }
        return;
      }
      case 'waitlist_offer': {
        if (entry.admission !== 'offered' || entry.offerExpiresAt === null) return;
        if (entry.captainUserId === null) return;
        await this.notifications.trigger({
          templateKey: 'events.tournament_waitlist_offer',
          recipients: [{ userId: entry.captainUserId }],
          variables: {
            ...withDivision,
            expiresAt: instantText(entry.offerExpiresAt, tournament.timezone),
          },
          idempotencyKey: `tournament-offer:${entry.id}:${String(entry.offerExpiresAt.getTime())}`,
          correlationId: tournament.id,
        });
        return;
      }
      case 'partner_invited':
      case 'partner_invited_email': {
        const member = members.find((row) => row.id === notice.memberId);
        if (
          member === undefined ||
          member.status !== 'invited' ||
          member.inviteExpiresAt === null
        ) {
          return;
        }
        const captainName = await this.captainName(members);
        const expiresAt = instantText(member.inviteExpiresAt, tournament.timezone);
        if (notice.kind === 'partner_invited') {
          if (member.userId === null) return;
          await this.notifications.trigger({
            templateKey: 'events.tournament_partner_invited',
            recipients: [{ userId: member.userId }],
            variables: { ...withDivision, captainName, expiresAt },
            idempotencyKey: `tournament-partner-invited:${member.id}`,
            correlationId: tournament.id,
          });
          return;
        }
        await this.notifications.trigger({
          templateKey: 'events.tournament_partner_invited_email',
          recipients: [{ email: notice.email }],
          variables: {
            tournamentTitle: tournament.title,
            divisionName: division.name,
            captainName,
            expiresAt,
            inviteUrl: joinUrlFor(base, tournament.id, notice.token),
          },
          idempotencyKey: `tournament-partner-invite-email:${member.id}`,
          correlationId: tournament.id,
        });
        return;
      }
    }
  }

  private async feeBillFailed(
    notice: Extract<TournamentNotice, { kind: 'fee_bill_failed' }>,
  ): Promise<void> {
    if (notice.organizerUserId === null) return;
    const base = await this.config.get('notification.web_base_url', {});
    await this.notifications.trigger({
      templateKey: 'events.tournament_fee_bill_failed',
      recipients: [{ userId: notice.organizerUserId }],
      variables: {
        tournamentId: notice.tournamentId,
        tournamentTitle: notice.tournamentTitle,
        amount: amountText(notice.amountMinor, notice.currency),
        billsUrl: new URL(
          `/tournaments/${encodeURIComponent(notice.tournamentId)}/manage`,
          base,
        ).toString(),
      },
      idempotencyKey: `tournament-fee-bill-failed:${notice.billId}`,
      correlationId: notice.tournamentId,
    });
  }

  /**
   * TASK-244d: a match's notice, from the committed match row. A notice whose
   * match moved on before it was sent (a confirmation already answered, a
   * schedule changed again) is dropped: the newer state sends its own.
   */
  private async matchNotice(
    notice: MatchNotice,
    tournament: TournamentRow,
    tournamentUrl: string,
  ): Promise<void> {
    const db = this.store.pool;
    const match = await this.matches.matchById(db, tournament.id, notice.matchId);
    if (match === null) return;
    const division = await this.store.divisionById(db, tournament.id, match.divisionId);
    if (division === null) return;
    // TASK-248b (q1420): a rotating-partner game's second player on each side
    // (`tournament_match_partners`) hears its notices like the side's first.
    const partners = await this.matches.partnersOf(db, [match.id]);
    const sideEntries = (side: 'a' | 'b'): string[] =>
      [
        side === 'a' ? match.entryA : match.entryB,
        ...partners.filter((partner) => partner.side === side).map((partner) => partner.entryId),
      ].filter((id): id is string => id !== null);
    const [members, names] = await Promise.all([
      this.store.membersOf(db, [...sideEntries('a'), ...sideEntries('b')]),
      this.entryNames(match, partners),
    ]);
    const sideUsers = (side: 'a' | 'b'): string[] => {
      const entries = new Set(sideEntries(side));
      return [...new Set(acceptedUsers(members.filter((member) => entries.has(member.entryId))))];
    };
    const players = [...new Set([...sideUsers('a'), ...sideUsers('b')])];
    const matchLabel = `${names.a} vs ${names.b}`;
    const variables = {
      tournamentId: tournament.id,
      tournamentTitle: tournament.title,
      tournamentUrl,
      divisionName: division.name,
      matchLabel,
    };

    switch (notice.kind) {
      case 'result_to_confirm': {
        if (match.status !== 'awaiting_confirmation' || match.confirmDueAt === null) return;
        let recipients = players;
        if (match.reportedBySide === 'a') recipients = sideUsers('b');
        if (match.reportedBySide === 'b') recipients = sideUsers('a');
        if (recipients.length === 0) return;
        await this.notifications.trigger({
          templateKey: 'events.tournament_result_to_confirm',
          recipients: recipients.map((userId) => ({ userId })),
          variables: {
            ...variables,
            score: scoreText(match.games, match.outcome),
            confirmBy: instantText(match.confirmDueAt, tournament.timezone),
          },
          idempotencyKey: `tournament-result-confirm:${notice.resultId}`,
          correlationId: tournament.id,
        });
        return;
      }
      case 'result_disputed': {
        const directors = (await this.store.staffOf(db, tournament.id))
          .filter((row) => row.role === 'director')
          .map((row) => row.userId);
        const recipients = [
          ...new Set([
            ...(tournament.organizerUserId === null ? [] : [tournament.organizerUserId]),
            ...directors,
          ]),
        ];
        if (recipients.length === 0) return;
        await this.notifications.trigger({
          templateKey: 'events.tournament_result_disputed',
          recipients: recipients.map((userId) => ({ userId })),
          variables: { ...variables, reason: notice.reason ?? '' },
          idempotencyKey: `tournament-result-disputed:${notice.resultId}`,
          correlationId: tournament.id,
        });
        return;
      }
      case 'result_final': {
        if (match.status !== 'final' || players.length === 0) return;
        await this.notifications.trigger({
          templateKey: 'events.tournament_result_final',
          recipients: players.map((userId) => ({ userId })),
          variables: {
            ...variables,
            score: scoreText(match.games, match.outcome),
            how: HOW_FINAL[notice.how],
          },
          idempotencyKey: `tournament-result-final:${notice.resultId}`,
          correlationId: tournament.id,
        });
        return;
      }
      case 'match_scheduled': {
        if (
          match.scheduleVersion !== notice.scheduleVersion ||
          match.scheduledAt === null ||
          match.courtLabel === null ||
          players.length === 0
        ) {
          return;
        }
        await this.notifications.trigger({
          templateKey: 'events.tournament_match_scheduled',
          recipients: players.map((userId) => ({ userId })),
          variables: {
            ...variables,
            courtLabel: match.courtLabel,
            scheduledAt: instantText(match.scheduledAt, tournament.timezone),
          },
          idempotencyKey: `tournament-match-scheduled:${match.id}:${String(match.scheduleVersion)}`,
          correlationId: tournament.id,
        });
        return;
      }
      case 'match_called': {
        if (match.status !== 'called' || players.length === 0) return;
        await this.notifications.trigger({
          templateKey: 'events.tournament_match_called',
          recipients: players.map((userId) => ({ userId })),
          variables: {
            tournamentId: tournament.id,
            tournamentTitle: tournament.title,
            tournamentUrl,
            matchLabel,
            courtLabel: match.courtLabel ?? 'your court',
          },
          idempotencyKey: `tournament-match-called:${match.id}:${String(match.scheduleVersion)}`,
          correlationId: tournament.id,
        });
      }
    }
  }

  /** Each side's name; a rotating-partner side names both its players ("Ana & Bo"). */
  private async entryNames(
    match: ScoredMatchRow,
    partners: readonly MatchPartnerRow[] = [],
  ): Promise<{ a: string; b: string }> {
    const db = this.store.pool;
    const nameOf = async (entryId: string | null): Promise<string | null> =>
      entryId === null ? null : ((await this.store.entryById(db, entryId))?.displayName ?? null);
    const sideName = async (side: 'a' | 'b'): Promise<string> => {
      const first = await nameOf(side === 'a' ? match.entryA : match.entryB);
      if (first === null) return 'To be decided';
      const partner = partners.find((row) => row.side === side);
      const second = partner === undefined ? null : await nameOf(partner.entryId);
      return second === null ? first : `${first} & ${second}`;
    };
    const [a, b] = await Promise.all([sideName('a'), sideName('b')]);
    return { a, b };
  }

  /** Accounts on a standing entry of the tournament, each once. */
  private async playersOf(tournament: TournamentRow): Promise<string[]> {
    const db = this.store.pool;
    const entries = (
      await Promise.all(
        (await this.store.divisionsOf(db, tournament.id)).map(async (division) =>
          this.store.entriesOfDivision(db, division.id),
        ),
      )
    )
      .flat()
      .filter((entry) => STANDING.has(entry.admission));
    const members = await this.store.membersOf(
      db,
      entries.map((entry) => entry.id),
    );
    return [...new Set(acceptedUsers(members))];
  }

  private async captainName(members: readonly MemberRow[]): Promise<string> {
    const captain = members.find((member) => member.role === 'captain');
    if (captain === undefined) return FALLBACK_CAPTAIN;
    if (captain.userId === null) return captain.displayName;
    const names = await this.names.displayNamesOf([captain.userId]);
    return names.get(captain.userId) ?? captain.displayName;
  }
}

function acceptedUsers(members: readonly MemberRow[]): string[] {
  return members.flatMap((member) =>
    member.status === 'accepted' && member.userId !== null ? [member.userId] : [],
  );
}
