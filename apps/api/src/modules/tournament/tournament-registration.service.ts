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

import { createHash, randomBytes } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';
import {
  ADMISSION_TRANSITIONS,
  TOURNAMENT_EMAIL_INVITEE_NAME,
  TOURNAMENT_TEAM_NAME_MAX,
  canTransition,
  type AdmissionState,
  type MyTournamentEntryView,
  type TournamentEntryView,
  type TournamentFeeRail,
} from '@jeiger/contracts';

import { ConfigStore } from '../config/config-store.service.js';
import { CONTACT_VAULT, type ContactVault } from '../identity/crypto/contact-vault.port.js';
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
import { TournamentNotifier, type TournamentNotice } from './tournament-notifier.service.js';
import { TournamentPaymentService } from './tournament-payment.service.js';
import { entryView } from './tournament-views.js';

const FALLBACK_NAME = 'Player';

export type TournamentEntrant = Pick<TournamentActor, 'userId' | 'flags'>;

/** TASK-244i: the SHA-256 (hex) an emailed invitation's token is stored as. */
export function inviteTokenHash(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/** What a registration names as its doubles partner: an account, or an address (TASK-244i). */
export interface TournamentRegistrationInput {
  readonly partnerUserId?: string;
  readonly partnerEmail?: string;
  readonly paymentRail?: TournamentFeeRail;
  /** TASK-246 (q1383): a team division's entry is named by its team; no other entry is. */
  readonly teamName?: string;
}

@Injectable()
export class TournamentRegistrationService {
  constructor(
    private readonly store: TournamentStore,
    private readonly gate: TournamentGate,
    private readonly admission: TournamentAdmissionService,
    private readonly config: ConfigStore,
    @Inject(PROFILE_NAMES) private readonly names: ProfileNameLookup,
    private readonly payments: TournamentPaymentService,
    @Inject(CONTACT_VAULT) private readonly vault: ContactVault,
    private readonly notifier: TournamentNotifier,
  ) {}

  async register(
    entrant: TournamentEntrant,
    tournamentId: string,
    divisionId: string,
    input: TournamentRegistrationInput,
    now = new Date(),
  ): Promise<TournamentEntryView> {
    const partnerHours = await this.config.get('tournament.partner_accept_hours');
    const refunds: string[] = [];
    const notices: TournamentNotice[] = [];
    const partnerEmail = input.partnerEmail?.trim().toLowerCase();
    if (input.partnerUserId !== undefined && partnerEmail !== undefined) {
      throw new TournamentRejectedError(
        'partner_invalid',
        'Name a partner by account or by email, not both.',
      );
    }
    const view = await this.store.transaction(async (db) => {
      const tournament = await this.visibleTournament(db, entrant, tournamentId);
      if (tournament.status !== 'registration_open') {
        throw new TournamentRejectedError('registration_closed', 'Registration is not open.');
      }
      const division = await this.activeDivision(db, tournamentId, divisionId);
      const paid = division.entryFeeMinor > 0;
      const rail = paid ? await this.payments.railFor(tournament, input.paymentRail) : null;
      const partnerUserId = input.partnerUserId;
      const namesPartner = partnerUserId !== undefined || partnerEmail !== undefined;
      if (division.entryKind === 'doubles' && !namesPartner) {
        throw new TournamentRejectedError('partner_required', 'A doubles entry names a partner.');
      }
      if (namesPartner && (division.entryKind !== 'doubles' || partnerUserId === entrant.userId)) {
        throw new TournamentRejectedError('partner_invalid', 'That partner cannot be named here.');
      }
      const teamName = input.teamName?.trim();
      if (division.entryKind === 'team' && (teamName === undefined || teamName === '')) {
        throw new TournamentRejectedError('team_name_required', 'A team entry names its team.');
      }
      if (division.entryKind !== 'team' && teamName !== undefined) {
        throw new TournamentRejectedError('team_name_invalid', 'Only a team entry takes a name.');
      }

      await this.store.advisoryLock(db, divisionLockKey(division.id));
      this.absorb(
        await this.admission.settle(db, division, now, offersPlaces(tournament.status)),
        tournamentId,
        refunds,
        notices,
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
        : namesPartner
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
        displayName:
          teamName === undefined || teamName === ''
            ? captainName
            : teamName.slice(0, TOURNAMENT_TEAM_NAME_MAX),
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
      const inviteExpiresAt = new Date(now.getTime() + partnerHours * 3_600_000);
      if (partnerUserId !== undefined) {
        const partner = await this.store.insertMember(db, {
          entryId: entry.id,
          userId: partnerUserId,
          displayName: names.get(partnerUserId) ?? FALLBACK_NAME,
          role: 'partner',
          status: 'invited',
          inviteExpiresAt,
        });
        notices.push({
          kind: 'partner_invited',
          tournamentId,
          entryId: entry.id,
          memberId: partner.id,
        });
      } else if (partnerEmail !== undefined) {
        // TASK-244i (q1366): a single-use token from the CSPRNG, stored only as its hash;
        // the address sealed for its column, held until the invitation is answered.
        const token = randomBytes(32).toString('base64url');
        const partner = await this.store.insertMember(db, {
          entryId: entry.id,
          userId: null,
          displayName: TOURNAMENT_EMAIL_INVITEE_NAME,
          role: 'partner',
          status: 'invited',
          inviteExpiresAt,
          inviteTokenHash: inviteTokenHash(token),
          inviteEmail: this.vault.seal('tournament_entry_members.email', partnerEmail),
        });
        notices.push({
          kind: 'partner_invited_email',
          tournamentId,
          entryId: entry.id,
          memberId: partner.id,
          email: partnerEmail,
          token,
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
      notices.push(...admissionNotices(tournamentId, entry.id, admission));
      return this.entryViewOf(db, tournamentId, entry);
    });
    await this.payments.executeRefunds(refunds);
    await this.notifier.send(notices);
    return view;
  }

  /**
   * TASK-244i (q1366): a signed-in person claims an emailed partner invitation
   * with its token. The member row is bound to their account — the token and
   * the sealed address forgotten in the same statement, so the link works once
   * — and the invitation is accepted exactly as an account invitation is. An
   * unknown, used or answered token is the same 404; a lapsed one is
   * `invite_expired`; the captain cannot claim their own entry.
   */
  async claim(
    entrant: TournamentEntrant,
    tournamentId: string,
    token: string,
    now = new Date(),
  ): Promise<TournamentEntryView> {
    const hash = inviteTokenHash(token);
    const claimed = await this.store.transaction(async (db) => {
      const tournament = await this.store.tournamentById(db, tournamentId, { forShare: true });
      if (tournament === null || tournament.status === 'draft') throw notFound();
      if (!(await this.gate.sportIsOn(tournament.sport, entrant.flags))) throw notFound();
      const member = await this.store.memberByInviteToken(db, tournamentId, hash);
      if (member === null || member.status !== 'invited') throw notFound();
      if (member.inviteExpiresAt !== null && member.inviteExpiresAt.getTime() <= now.getTime()) {
        // Lapsed: the division's next touch declines it; the link is refused now.
        throw new TournamentRejectedError('invite_expired', 'This invitation has lapsed.');
      }
      const entry = await this.store.entryInTournament(db, tournamentId, member.entryId);
      if (entry === null) throw notFound();
      if (entry.captainUserId === entrant.userId) {
        throw new TournamentRejectedError(
          'partner_invalid',
          'You cannot accept an invitation to your own entry.',
        );
      }
      const name = (await this.namesOf([entrant.userId])).get(entrant.userId) ?? FALLBACK_NAME;
      const bound = await this.store.claimMember(db, member.id, entrant.userId, name);
      if (bound === null) throw notFound();
      return entry.id;
    });
    // The claim stands even if accepting is then refused (the place is gone, the person is
    // already entered): they hold the invitation and may answer it like any other.
    return this.answerPartner(entrant, tournamentId, claimed, true, now);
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
    const notices: TournamentNotice[] = [];
    const view = await this.store.transaction(async (db) => {
      const { tournament, division, entry } = await this.locate(db, tournamentId, entryId);
      if (accept && !(await this.gate.sportIsOn(tournament.sport, entrant.flags))) {
        throw notFound();
      }
      await this.store.advisoryLock(db, divisionLockKey(division.id));
      this.absorb(
        await this.admission.settle(db, division, now, offersPlaces(tournament.status)),
        tournamentId,
        refunds,
        notices,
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
        this.absorb(
          await this.admission.settle(db, division, now, offersPlaces(tournament.status)),
          tournamentId,
          refunds,
          notices,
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
        const moved = await this.admit(
          db,
          tournament,
          division,
          current,
          ['pending_partner'],
          now,
          {
            displayName: teamName,
          },
        );
        notices.push(...admissionNotices(tournamentId, moved.id, moved.admission));
      } else {
        // Still waitlisted: now complete, so it can be offered the next free place.
        await this.store.moveAdmission(db, entry.id, [current.admission], current.admission, {
          displayName: teamName,
          offerExpiresAt: current.offerExpiresAt,
        });
        this.absorb(
          await this.admission.settle(db, division, now, offersPlaces(tournament.status)),
          tournamentId,
          refunds,
          notices,
        );
      }
      return this.entryViewOf(db, tournamentId, await this.reload(db, tournamentId, entry.id));
    });
    await this.payments.executeRefunds(refunds);
    await this.notifier.send(notices);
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
    const notices: TournamentNotice[] = [];
    const answer = await this.store.transaction(async (db) => {
      const { tournament, division, entry } = await this.locate(db, tournamentId, entryId);
      if (entry.captainUserId !== entrant.userId) throw notFound();
      if (!(await this.gate.sportIsOn(tournament.sport, entrant.flags))) throw notFound();
      await this.store.advisoryLock(db, divisionLockKey(division.id));
      this.absorb(
        await this.admission.settle(db, division, now, offersPlaces(tournament.status)),
        tournamentId,
        refunds,
        notices,
      );
      const current = await this.reload(db, tournamentId, entry.id);
      if (current.admission !== 'offered') {
        throw current.admission === 'withdrawn' && entry.admission === 'offered'
          ? new TournamentRejectedError('offer_expired', 'This offer has lapsed.')
          : new TournamentRejectedError('transition', 'There is no place on offer.');
      }
      const moved = await this.admit(db, tournament, division, current, ['offered'], now);
      notices.push(...admissionNotices(tournamentId, moved.id, moved.admission));
      return this.entryViewOf(db, tournamentId, moved);
    });
    await this.payments.executeRefunds(refunds);
    await this.notifier.send(notices);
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
    const notices: TournamentNotice[] = [];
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
      this.absorb(
        await this.admission.settle(db, division, now, offersPlaces(tournament.status)),
        tournamentId,
        refunds,
        notices,
      );
      return this.entryViewOf(db, tournamentId, await this.reload(db, tournamentId, entry.id));
    });
    await this.payments.executeRefunds(refunds);
    await this.notifier.send(notices);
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

  /** A settle pass's refunds to make, and its waitlist offers to announce, after the commit. */
  private absorb(
    settled: { readonly refunds: readonly string[]; readonly offered: readonly string[] },
    tournamentId: string,
    refunds: string[],
    notices: TournamentNotice[],
  ): void {
    refunds.push(...settled.refunds);
    for (const entryId of settled.offered) {
      notices.push({ kind: 'waitlist_offer', tournamentId, entryId });
    }
  }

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
    // TASK-246 (q1383): a team's fee is one share, the captain's — never its roster's.
    const payers = (await this.store.membersOf(db, [entry.id])).flatMap((member) =>
      member.status === 'accepted' &&
      member.userId !== null &&
      (division.entryKind !== 'team' || member.role === 'captain')
        ? [member.userId]
        : [],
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

/** TASK-244i: what an entry's new admission tells its players (q1368). */
function admissionNotices(
  tournamentId: string,
  entryId: string,
  admission: AdmissionState,
): TournamentNotice[] {
  if (admission === 'confirmed') return [{ kind: 'entry_confirmed', tournamentId, entryId }];
  if (admission === 'pending_payment') return [{ kind: 'payment_due', tournamentId, entryId }];
  return [];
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
