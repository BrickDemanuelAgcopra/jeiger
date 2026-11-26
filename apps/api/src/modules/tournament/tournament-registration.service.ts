/**
 * A player's side of a division: register, answer a partner invitation, take an
 * offered place, withdraw (`TRN-4`; TASK-244b, PDD §8.14).
 *
 * A free singles entry is `confirmed` at once while a place is free; a doubles
 * captain names a partner by account, the entry is `pending_partner` (holding
 * its place) and the partner has `tournament.partner_accept_hours` to accept,
 * which confirms it. A full division takes the entry onto its **waitlist**;
 * when a place frees, the head of the waitlist is `offered` it for
 * `tournament.waitlist_offer_minutes`.
 *
 * **Paid entry** (TASK-244c, `TRN-5`): where a free entry would be confirmed, a
 * paid one becomes `pending_payment` instead — holding its place for its rail's
 * hold — and every member who has accepted gets a share to pay
 * (`TournamentPaymentService`); it is confirmed when the last share is paid.
 * The rail is chosen at registration from the region's
 * `tournament.payment_rails`. A withdrawal decides each paid share by
 * `tournament.refund_schedule` (a confirmed entry) or in full (one that never
 * held its place for good).
 *
 * **Capacity** is a sum across rows, so every path takes the division's advisory
 * lock (`divisionLockKey`) and settles lapsed deadlines before it counts
 * (`TournamentAdmissionService.settle`). Admissions move only as
 * `ADMISSION_TRANSITIONS` allows; the store's conditional `UPDATE`s mean a racing
 * second answer finds nothing to move.
 *
 * **No plan is asked**: §29 sells running tournaments, never entering one. The
 * flags are asked in the player's own context — `tournaments` and the sport's —
 * at every act that begins something; withdrawing and declining are never gated,
 * because switching tournaments off must not keep anybody in one.
 */

import { Inject, Injectable } from '@nestjs/common';
import {
  ADMISSION_TRANSITIONS,
  canTransition,
  type AdmissionState,
  type MyTournamentEntryView,
  type TournamentEntryView,
  type TournamentFeeRail,
} from '@jeiger/contracts';

import { ConfigStore } from '../config/config-store.service.js';
import { PROFILE_NAMES, type ProfileNameLookup } from '../profile/directory/profile-names.port.js';
import { TournamentRejectedError } from './tournament.errors.js';
import {
  TournamentStore,
  divisionLockKey,
  type Db,
  type DivisionRow,
  type EntryRow,
  type MemberRow,
  type TournamentRow,
} from './tournament.store.js';
import { placesHeld } from './tournament-admission.js';
import { TournamentAdmissionService, offersPlaces } from './tournament-admission.service.js';
import { TournamentGate, type TournamentActor } from './tournament-gate.service.js';
import { TournamentPaymentService } from './tournament-payment.service.js';
import { entryView } from './tournament-views.js';

const FALLBACK_NAME = 'Player';

export type TournamentEntrant = Pick<TournamentActor, 'userId' | 'flags'>;

@Injectable()
export class TournamentRegistrationService {
  constructor(
    private readonly store: TournamentStore,
    private readonly gate: TournamentGate,
    private readonly admission: TournamentAdmissionService,
    private readonly config: ConfigStore,
    @Inject(PROFILE_NAMES) private readonly names: ProfileNameLookup,
    private readonly payments: TournamentPaymentService,
  ) {}

  async register(
    entrant: TournamentEntrant,
    tournamentId: string,
    divisionId: string,
    input: { readonly partnerUserId?: string; readonly paymentRail?: TournamentFeeRail },
    now = new Date(),
  ): Promise<TournamentEntryView> {
    const partnerHours = await this.config.get('tournament.partner_accept_hours');
    const refunds: string[] = [];
    const view = await this.store.transaction(async (db) => {
      const tournament = await this.visibleTournament(db, entrant, tournamentId);
      if (tournament.status !== 'registration_open') {
        throw new TournamentRejectedError('registration_closed', 'Registration is not open.');
      }
      const division = await this.activeDivision(db, tournamentId, divisionId);
      const paid = division.entryFeeMinor > 0;
      const rail = paid ? await this.payments.railFor(tournament, input.paymentRail) : null;
      const partnerUserId = input.partnerUserId;
      if (division.entryKind === 'doubles' && partnerUserId === undefined) {
        throw new TournamentRejectedError('partner_required', 'A doubles entry names a partner.');
      }
      if (
        partnerUserId !== undefined &&
        (division.entryKind !== 'doubles' || partnerUserId === entrant.userId)
      ) {
        throw new TournamentRejectedError('partner_invalid', 'That partner cannot be named here.');
      }

      await this.store.advisoryLock(db, divisionLockKey(division.id));
      refunds.push(
        ...(await this.admission.settle(db, division, now, offersPlaces(tournament.status)))
          .refunds,
      );
      if (await this.store.isEnteredInDivision(db, division.id, entrant.userId)) {
        throw new TournamentRejectedError('already_entered', 'You are already in this division.');
      }
      if (
        partnerUserId !== undefined &&
        (await this.store.isEnteredInDivision(db, division.id, partnerUserId))
      ) {
        throw new TournamentRejectedError('partner_invalid', 'Your partner is already entered.');
      }

      const held = placesHeld(await this.store.entriesOfDivision(db, division.id));
      const full = held >= division.capacity;
      const admission: AdmissionState = full
        ? 'waitlisted'
        : partnerUserId !== undefined
          ? 'pending_partner'
          : paid
            ? 'pending_payment'
            : 'confirmed';
      const paymentDueAt =
        admission === 'pending_payment' && rail !== null
          ? await this.payments.holdUntil(rail, tournament, now)
          : null;
      const names = await this.namesOf([
        entrant.userId,
        ...(partnerUserId === undefined ? [] : [partnerUserId]),
      ]);
      const captainName = names.get(entrant.userId) ?? FALLBACK_NAME;
      const entry = await this.store.insertEntry(db, {
        divisionId: division.id,
        captainUserId: entrant.userId,
        displayName: captainName,
        admission,
        ...(paid ? { payment: 'pending' as const, paymentRail: rail, paymentDueAt } : {}),
      });
      await this.store.insertMember(db, {
        entryId: entry.id,
        userId: entrant.userId,
        displayName: captainName,
        role: 'captain',
        status: 'accepted',
        inviteExpiresAt: null,
      });
      if (partnerUserId !== undefined) {
        await this.store.insertMember(db, {
          entryId: entry.id,
          userId: partnerUserId,
          displayName: names.get(partnerUserId) ?? FALLBACK_NAME,
          role: 'partner',
          status: 'invited',
          inviteExpiresAt: new Date(now.getTime() + partnerHours * 3_600_000),
        });
      }
      if (admission === 'pending_payment' && rail !== null) {
        await this.payments.openShares(
          db,
          tournament,
          division,
          entry,
          [entrant.userId],
          rail,
          now,
        );
      }
      return this.entryViewOf(db, tournamentId, entry);
    });
    await this.payments.executeRefunds(refunds);
    return view;
  }

  /** The invited partner accepts (the entry is confirmed, or stays waitlisted) or declines. */
  async answerPartner(
    entrant: TournamentEntrant,
    tournamentId: string,
    entryId: string,
    accept: boolean,
    now = new Date(),
  ): Promise<TournamentEntryView> {
    const refunds: string[] = [];
    const view = await this.store.transaction(async (db) => {
      const { tournament, division, entry } = await this.locate(db, tournamentId, entryId);
      if (accept && !(await this.gate.sportIsOn(tournament.sport, entrant.flags))) {
        throw notFound();
      }
      await this.store.advisoryLock(db, divisionLockKey(division.id));
      refunds.push(
        ...(await this.admission.settle(db, division, now, offersPlaces(tournament.status)))
          .refunds,
      );
      const members = await this.store.membersOf(db, [entry.id]);
      const invitation = members.find(
        (member) => member.userId === entrant.userId && member.role === 'partner',
      );
      if (invitation === undefined) throw notFound();
      if (invitation.status !== 'invited') {
        const lapsed =
          invitation.status === 'declined' &&
          invitation.inviteExpiresAt !== null &&
          invitation.inviteExpiresAt.getTime() <= now.getTime();
        throw lapsed
          ? new TournamentRejectedError('invite_expired', 'This invitation has lapsed.')
          : new TournamentRejectedError('transition', 'This invitation was already answered.');
      }

      if (!accept) {
        await this.store.answerMember(db, invitation.id, 'declined', now);
        const declined = await this.store.moveAdmission(
          db,
          entry.id,
          ['pending_partner', 'waitlisted'],
          'withdrawn',
        );
        if (declined !== null) {
          refunds.push(...(await this.admission.closeEntry(db, entry.id, { kind: 'full' }, now)));
        }
        refunds.push(
          ...(await this.admission.settle(db, division, now, offersPlaces(tournament.status)))
            .refunds,
        );
        return this.entryViewOf(db, tournamentId, await this.reload(db, tournamentId, entry.id));
      }

      if (!offersPlaces(tournament.status)) {
        throw new TournamentRejectedError('registration_closed', 'The draw is already made.');
      }
      if (await this.enteredElsewhere(db, division.id, entrant.userId, entry.id)) {
        throw new TournamentRejectedError('already_entered', 'You are already in this division.');
      }
      await this.store.answerMember(db, invitation.id, 'accepted', now);
      const captain = members.find((member) => member.role === 'captain');
      const teamName = joinNames(captain?.displayName ?? FALLBACK_NAME, invitation.displayName);
      const current = await this.reload(db, tournamentId, entry.id);
      if (current.admission === 'pending_partner') {
        await this.admit(db, tournament, division, current, ['pending_partner'], now, {
          displayName: teamName,
        });
      } else {
        // Still waitlisted: now complete, so it can be offered the next free place.
        await this.store.moveAdmission(db, entry.id, [current.admission], current.admission, {
          displayName: teamName,
          offerExpiresAt: current.offerExpiresAt,
        });
        refunds.push(
          ...(await this.admission.settle(db, division, now, offersPlaces(tournament.status)))
            .refunds,
        );
      }
      return this.entryViewOf(db, tournamentId, await this.reload(db, tournamentId, entry.id));
    });
    await this.payments.executeRefunds(refunds);
    return view;
  }

  /** The captain takes the place the waitlist offered, while the offer stands. */
  async acceptOffer(
    entrant: TournamentEntrant,
    tournamentId: string,
    entryId: string,
    now = new Date(),
  ): Promise<TournamentEntryView> {
    const refunds: string[] = [];
    const answer = await this.store.transaction(async (db) => {
      const { tournament, division, entry } = await this.locate(db, tournamentId, entryId);
      if (entry.captainUserId !== entrant.userId) throw notFound();
      if (!(await this.gate.sportIsOn(tournament.sport, entrant.flags))) throw notFound();
      await this.store.advisoryLock(db, divisionLockKey(division.id));
      refunds.push(
        ...(await this.admission.settle(db, division, now, offersPlaces(tournament.status)))
          .refunds,
      );
      const current = await this.reload(db, tournamentId, entry.id);
      if (current.admission !== 'offered') {
        throw current.admission === 'withdrawn' && entry.admission === 'offered'
          ? new TournamentRejectedError('offer_expired', 'This offer has lapsed.')
          : new TournamentRejectedError('transition', 'There is no place on offer.');
      }
      const moved = await this.admit(db, tournament, division, current, ['offered'], now);
      return this.entryViewOf(db, tournamentId, moved);
    });
    await this.payments.executeRefunds(refunds);
    return answer;
  }

  /** Any accepted member withdraws the entry; the freed place goes to the waitlist. */
  async withdraw(
    entrant: TournamentEntrant,
    tournamentId: string,
    entryId: string,
    now = new Date(),
  ): Promise<TournamentEntryView> {
    const refunds: string[] = [];
    const view = await this.store.transaction(async (db) => {
      const { tournament, division, entry } = await this.locate(db, tournamentId, entryId);
      const members = await this.store.membersOf(db, [entry.id]);
      const mine = members.find(
        (member) => member.userId === entrant.userId && member.status === 'accepted',
      );
      if (mine === undefined) throw notFound();
      await this.store.advisoryLock(db, divisionLockKey(division.id));
      const current = await this.reload(db, tournamentId, entry.id);
      if (!canTransition(ADMISSION_TRANSITIONS, current.admission, 'withdrawn')) {
        throw new TournamentRejectedError('transition', 'This entry cannot be withdrawn now.', {
          admission: current.admission,
        });
      }
      const moved = await this.store.moveAdmission(db, entry.id, [current.admission], 'withdrawn');
      if (moved === null) throw new TournamentRejectedError('transition', 'This entry moved.');
      const decision = await this.payments.withdrawalDecision(
        tournament,
        current.admission === 'confirmed',
        now,
      );
      refunds.push(...(await this.admission.closeEntry(db, entry.id, decision, now)));
      refunds.push(
        ...(await this.admission.settle(db, division, now, offersPlaces(tournament.status)))
          .refunds,
      );
      return this.entryViewOf(db, tournamentId, await this.reload(db, tournamentId, entry.id));
    });
    await this.payments.executeRefunds(refunds);
    return view;
  }

  /** Every entry the person is on, any state. */
  async mine(userId: string): Promise<MyTournamentEntryView[]> {
    const db = this.store.pool;
    const rows = await this.store.entriesOfMember(db, userId);
    const ids = rows.map((row) => row.entry.id);
    const [members, payments] = await Promise.all([
      this.store.membersOf(db, ids),
      this.store.paymentsOf(db, ids),
    ]);
    return rows.map((row) => ({
      entry: entryView(row.entry, members, row.tournamentId, payments),
      tournamentTitle: row.tournamentTitle,
      tournamentStatus: row.tournamentStatus,
      divisionName: row.divisionName,
    }));
  }

  /* ------------------------------------------------------------- helpers */

  /**
   * Give an entry the place it holds: `confirmed` in a free division; in a paid
   * one `pending_payment`, holding the place for its rail's hold, with a share
   * opened for every member who has accepted (TASK-244c).
   */
  private async admit(
    db: Db,
    tournament: TournamentRow,
    division: DivisionRow,
    entry: EntryRow,
    from: readonly AdmissionState[],
    now: Date,
    options: { readonly displayName?: string } = {},
  ): Promise<EntryRow> {
    const paid = division.entryFeeMinor > 0;
    assertMove(entry.admission, paid ? 'pending_payment' : 'confirmed');
    if (!paid) {
      const moved = await this.store.moveAdmission(db, entry.id, from, 'confirmed', options);
      if (moved === null) throw new TournamentRejectedError('transition', 'This entry moved.');
      return moved;
    }
    const rail =
      entry.paymentRail === 'card' || entry.paymentRail === 'offline'
        ? entry.paymentRail
        : await this.payments.railFor(tournament, undefined);
    const paymentDueAt = await this.payments.holdUntil(rail, tournament, now);
    const moved = await this.store.moveAdmission(db, entry.id, from, 'pending_payment', {
      ...options,
      paymentDueAt,
    });
    if (moved === null) throw new TournamentRejectedError('transition', 'This entry moved.');
    const payers = (await this.store.membersOf(db, [entry.id])).flatMap((member) =>
      member.status === 'accepted' && member.userId !== null ? [member.userId] : [],
    );
    await this.payments.openShares(db, tournament, division, moved, payers, rail, now);
    return moved;
  }

  /** A tournament the entrant may see: published or later, with its flags on. */
  private async visibleTournament(
    db: Db,
    entrant: TournamentEntrant,
    tournamentId: string,
  ): Promise<TournamentRow> {
    const tournament = await this.store.tournamentById(db, tournamentId, { forShare: true });
    if (tournament === null || tournament.status === 'draft') throw notFound();
    if (!(await this.gate.sportIsOn(tournament.sport, entrant.flags))) throw notFound();
    return tournament;
  }

  private async activeDivision(
    db: Db,
    tournamentId: string,
    divisionId: string,
  ): Promise<DivisionRow> {
    const division = await this.store.divisionById(db, tournamentId, divisionId);
    if (division === null || division.status !== 'active') throw notFound();
    return division;
  }

  private async locate(
    db: Db,
    tournamentId: string,
    entryId: string,
  ): Promise<{ tournament: TournamentRow; division: DivisionRow; entry: EntryRow }> {
    const tournament = await this.store.tournamentById(db, tournamentId, { forShare: true });
    if (tournament === null || tournament.status === 'draft') throw notFound();
    const entry = await this.store.entryInTournament(db, tournamentId, entryId);
    if (entry === null) throw notFound();
    const division = await this.store.divisionById(db, tournamentId, entry.divisionId);
    if (division === null) throw notFound();
    return { tournament, division, entry };
  }

  private async reload(db: Db, tournamentId: string, entryId: string): Promise<EntryRow> {
    const entry = await this.store.entryInTournament(db, tournamentId, entryId);
    if (entry === null) throw notFound();
    return entry;
  }

  /** Whether the person has accepted a place on another live entry of the division. */
  private async enteredElsewhere(
    db: Db,
    divisionId: string,
    userId: string,
    exceptEntryId: string,
  ): Promise<boolean> {
    const entries = (await this.store.entriesOfDivision(db, divisionId)).filter(
      (entry) =>
        entry.id !== exceptEntryId &&
        entry.admission !== 'withdrawn' &&
        entry.admission !== 'disqualified',
    );
    const members: MemberRow[] = await this.store.membersOf(
      db,
      entries.map((entry) => entry.id),
    );
    // An open invitation elsewhere does not count: the person may hold several and accept one.
    return members.some((member) => member.userId === userId && member.status === 'accepted');
  }

  private async entryViewOf(
    db: Db,
    tournamentId: string,
    entry: EntryRow,
  ): Promise<TournamentEntryView> {
    const members = await this.store.membersOf(db, [entry.id]);
    const payments = await this.store.paymentsOf(db, [entry.id]);
    return entryView(entry, members, tournamentId, payments);
  }

  private async namesOf(userIds: readonly string[]): Promise<ReadonlyMap<string, string>> {
    const names = await this.names.displayNamesOf(userIds);
    return new Map([...names].map(([id, name]) => [id, name.slice(0, 80)]));
  }
}

function joinNames(captain: string, partner: string): string {
  return `${captain} / ${partner}`.slice(0, 160);
}

function assertMove(from: AdmissionState, to: AdmissionState): void {
  if (!canTransition(ADMISSION_TRANSITIONS, from, to)) {
    throw new TournamentRejectedError('transition', 'This entry cannot move that way.', {
      admission: from,
    });
  }
}

function notFound(): TournamentRejectedError {
  return new TournamentRejectedError('not_found', 'No such tournament or entry.');
}
