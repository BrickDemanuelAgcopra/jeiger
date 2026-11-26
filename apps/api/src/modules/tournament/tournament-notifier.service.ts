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
