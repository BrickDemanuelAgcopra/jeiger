/**
 * An organizer's tournament, from draft to a locked draw (`TRN-1`–`TRN-4`;
 * TASK-244b, PDD §8.14).
 *
 * Every write reads the row under `FOR UPDATE`, asks the contracts transition
 * table (`canTransition(TOURNAMENT_TRANSITIONS, …)`) and moves it with a
 * conditional `UPDATE`, so two presses end as one success and one 409.
 *
 * **Gating** is `TournamentGate`'s: drafting asks `tournament.create` (on the
 * route as well), publishing asks it here because the route spends
 * `tournaments.per_month`, and the run acts — registration, the draw, seeds,
 * staff — pass on a **completion grant** when only the plan refused (q1358).
 * Cancelling asks nothing but ownership: switching tournaments off, or a lapsed
 * plan, must never leave an organizer unable to call one off. A Super Admin may
 * cancel anybody's (`adminCancel`, PRD §12 q1371): the same path with the same
 * refunds, a required reason, and an `admin_audit` row in the same transaction.
 *
 * **Paid entry** (TASK-244c): a division with a fee asks `tournament.paid_entry`
 * (so the refusal is the pipeline's when the organizer lacks it) and needs a
 * rail the region offers (`tournament.payment_rails`). Cancelling decides every
 * paid share — a full refund, the platform fee by
 * `tournament.platform_fee_refundable` — and makes the card refunds after the
 * commit (`TournamentPaymentService`).
 *
 * **Fee bills** (TASK-244h, q1363): publishing a tournament with a priced
 * division asks `TournamentFeeBillService.assertMayPublish` — refused while the
 * organizer is past due on a fee bill, and, when the offline rail can pay a
 * division at a fee above zero, refused without a saved card to bill. Nothing
 * that runs a published tournament asks it.
 *
 * **USTA seeding** (TASK-245a, q1374): a division drawn on the USTA sheet seeds
 * exactly the entries the organizer seeded — a power of two within
 * `ustaMaxSeeds`, or the lock refuses `invalid_seed_count` naming the maximum —
 * and the lot is drawn from a fresh random seed stored in the stage's settings.
 */

import { randomUUID } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';
import {
  TOURNAMENT_TRANSITIONS,
  TournamentRulesetSettingsSchema,
  canTransition,
  formatEntryKindProblem,
  formatSettingsProblem,
  golfDivisionFits,
  seedingOf,
  teamRulesOf,
  teamSizeOf,
  teamTieSettingsProblem,
  type TournamentEntryKind,
  type TournamentEntryView,
  type TournamentFeePayer,
  type TournamentFormat,
  type TournamentFormatSettings,
  type TournamentManageView,
  type TournamentRulesetSettings,
  type TournamentSport,
  type TournamentStaffRole,
  type TournamentStaffView,
  type TournamentStatus,
  type TournamentView,
} from '@jeiger/contracts';

import { AuditService } from '../config/audit.service.js';
import { PROFILE_NAMES, type ProfileNameLookup } from '../profile/directory/profile-names.port.js';
import { TournamentRejectedError } from './tournament.errors.js';
import {
  TournamentStore,
  divisionLockKey,
  type Db,
  type DivisionRow,
  type TournamentDraftPatch,
  type TournamentRow,
} from './tournament.store.js';
import { placesHeld } from './tournament-admission.js';
import { TournamentAdmissionService, offersPlaces } from './tournament-admission.service.js';
import { TournamentFeeBillService } from './tournament-fee-bill.service.js';
import {
  entryOfSource,
  planDivisionDraw,
  seedOrder,
  ustaSeedProblem,
  type DrawOptions,
  type PlannedStage,
} from './tournament-draw.js';
import { TournamentGate, type TournamentActor } from './tournament-gate.service.js';
import { TournamentNotifier, type TournamentNotice } from './tournament-notifier.service.js';
import { TournamentPaymentService } from './tournament-payment.service.js';
import { entryView, organizerNameOf, staffView, tournamentView } from './tournament-views.js';

export interface NewTournamentInput {
  readonly sport: TournamentSport;
  readonly title: string;
  readonly description?: string | null;
  readonly region: string;
  readonly currency: string;
  readonly timezone: string;
  readonly startsAt: Date;
  readonly endsAt: Date;
  readonly feePayer?: TournamentFeePayer;
  readonly rulesetId?: string;
}

export interface DivisionInput {
  readonly name: string;
  readonly entryKind: TournamentEntryKind;
  readonly format: TournamentFormat;
  readonly formatSettings: TournamentFormatSettings;
  readonly capacity: number;
  readonly entryFeeMinor: number;
}

/** A division edit: any field, and any of the format settings (merged onto the stored ones). */
export type DivisionPatchInput = Partial<Omit<DivisionInput, 'formatSettings'>> & {
  readonly formatSettings?: Partial<TournamentFormatSettings>;
};

/**
 * The format settings after an edit. Leaving `pools_knockout` clears the pool
 * numbers nobody re-sent, so a division that stops having pools stops naming them;
 * likewise (TASK-245a) leaving `double_elimination` drops its grand-final reset and
 * leaving `single_elimination` its seeding.
 */
export function mergeFormatSettings(
  current: Pick<DivisionRow, 'format' | 'formatSettings'>,
  patch: DivisionPatchInput,
): TournamentFormatSettings {
  const format = patch.format ?? current.format;
  const { grandFinalReset, seeding, swiss, rotating, teamTie, ...kept } = current.formatSettings;
  // TASK-245b (q1440): a division that stops being a team division stops playing ties.
  const kind = patch.entryKind;
  const base: TournamentFormatSettings = {
    ...(format === 'pools_knockout' ? kept : { ...kept, pools: null, qualifiersPerPool: null }),
    ...(format === 'double_elimination' && grandFinalReset !== undefined
      ? { grandFinalReset }
      : {}),
    ...(format === 'single_elimination' && seeding !== undefined ? { seeding } : {}),
    // TASK-248: leaving `swiss` drops its rounds and tie-breaks.
    ...(format === 'swiss' && swiss !== undefined ? { swiss } : {}),
    // TASK-248a: leaving `rotating_partners` drops its rounds and courts.
    ...(format === 'rotating_partners' && rotating !== undefined ? { rotating } : {}),
    ...(teamTie !== undefined && (kind === undefined || kind === 'team') ? { teamTie } : {}),
  };
  return storedFormatSettings({ ...base, ...patch.formatSettings });
}

/**
 * TASK-245a: format settings as stored — `seeding: standard` (the default) is not
 * written, so a division that never chose USTA seeding carries no new key on the
 * wire and an app built before the option still parses it (q1378).
 */
export function storedFormatSettings(settings: TournamentFormatSettings): TournamentFormatSettings {
  if (settings.seeding !== 'standard') return settings;
  const { seeding: _standard, ...rest } = settings;
  return rest;
}

/**
 * TASK-244i (q1367): the statuses in which a published tournament's divisions
 * may still change their safe fields or be removed — before the draw locks.
 */
const BEFORE_DRAW: ReadonlySet<TournamentStatus> = new Set([
  'published',
  'registration_open',
  'registration_closed',
]);

/** The fields a published division may still change (q1367): its name and a raised capacity. */
const SAFE_AFTER_PUBLISH = new Set(['name', 'capacity']);

@Injectable()
export class TournamentOrganizerService {
  constructor(
    private readonly store: TournamentStore,
    private readonly gate: TournamentGate,
    private readonly admission: TournamentAdmissionService,
    private readonly payments: TournamentPaymentService,
    private readonly feeBills: TournamentFeeBillService,
    @Inject(PROFILE_NAMES) private readonly names: ProfileNameLookup,
    private readonly notifier: TournamentNotifier,
    private readonly audit: AuditService,
  ) {}

  /* --------------------------------------------------------------- drafts */

  async create(actor: TournamentActor, input: NewTournamentInput): Promise<TournamentView> {
    await this.gate.assertSportOn(actor, input.sport);
    assertWindow(input.startsAt, input.endsAt);
    return this.store.transaction(async (db) => {
      const ruleset = await this.rulesetFor(db, input.sport, input.rulesetId);
      const row = await this.store.insertTournament(db, {
        organizerUserId: actor.userId,
        sport: input.sport,
        title: input.title,
        description: input.description ?? null,
        region: input.region,
        currency: input.currency,
        timezone: input.timezone,
        startsAt: input.startsAt,
        endsAt: input.endsAt,
        rulesetId: ruleset.id,
        feePayer: input.feePayer ?? 'participant',
      });
      return this.viewOf(db, row);
    });
  }

  async update(
    actor: TournamentActor,
    tournamentId: string,
    patch: TournamentDraftPatch,
  ): Promise<TournamentView> {
    return this.store.transaction(async (db) => {
      const current = await this.ownDraft(db, actor, tournamentId);
      await this.gate.assertSportOn(actor, current.sport);
      assertWindow(patch.startsAt ?? current.startsAt, patch.endsAt ?? current.endsAt);
      if (patch.rulesetId !== undefined) await this.rulesetFor(db, current.sport, patch.rulesetId);
      const row = await this.store.updateTournamentDraft(db, tournamentId, patch);
      if (row === null) throw transitionRefusal(current.status);
      return this.viewOf(db, row);
    });
  }

  async addDivision(
    actor: TournamentActor,
    tournamentId: string,
    input: DivisionInput,
  ): Promise<TournamentView> {
    return this.store.transaction(async (db) => {
      const tournament = await this.ownDraft(db, actor, tournamentId);
      await this.gate.assertSportOn(actor, tournament.sport);
      const divisions = await this.store.divisionsOf(db, tournamentId);
      await this.assertDivisionsWithin(actor, divisions.length + 1);
      const formatSettings = storedFormatSettings(input.formatSettings);
      const settings = await this.assertDivision(db, actor, tournament, {
        ...input,
        formatSettings,
      });
      await this.store.insertDivision(db, {
        tournamentId,
        name: input.name,
        entryKind: input.entryKind,
        teamSize: divisionTeamSize(input.entryKind, settings),
        format: input.format,
        formatSettings,
        capacity: input.capacity,
        entryFeeMinor: input.entryFeeMinor,
      });
      return this.viewOf(db, tournament);
    });
  }

  async updateDivision(
    actor: TournamentActor,
    tournamentId: string,
    divisionId: string,
    patch: DivisionPatchInput,
  ): Promise<TournamentView> {
    const notices: TournamentNotice[] = [];
    const view = await this.store.transaction(async (db) => {
      const owned = await this.ownLocked(db, actor.userId, tournamentId);
      if (owned.status !== 'draft') {
        return this.updatePublishedDivision(db, actor, owned, divisionId, patch, notices);
      }
      const tournament = owned;
      await this.gate.assertSportOn(actor, tournament.sport);
      const current = await this.store.divisionById(db, tournamentId, divisionId);
      if (current === null) throw new TournamentRejectedError('not_found', 'No such division.');
      const next: DivisionInput = {
        name: patch.name ?? current.name,
        entryKind: patch.entryKind ?? current.entryKind,
        format: patch.format ?? current.format,
        formatSettings: mergeFormatSettings(current, patch),
        capacity: patch.capacity ?? current.capacity,
        entryFeeMinor: patch.entryFeeMinor ?? current.entryFeeMinor,
      };
      const settings = await this.assertDivision(db, actor, tournament, next);
      await this.store.updateDivision(db, divisionId, {
        ...next,
        teamSize: divisionTeamSize(next.entryKind, settings),
      });
      return this.viewOf(db, tournament);
    });
    await this.notifier.send(notices);
    return view;
  }

  /**
   * TASK-244i (q1367): remove a division. A draft's division is deleted (a
   * draft has no entries). Before the draw locks, a published tournament's
   * division with no entry holding a place is cancelled instead — the row stays
   * for its history — and any waitlisted entry is withdrawn, under the
   * division's lock so no registration lands between the count and the move.
   */
  async removeDivision(
    actor: TournamentActor,
    tournamentId: string,
    divisionId: string,
    now = new Date(),
  ): Promise<TournamentView> {
    const refunds: string[] = [];
    const view = await this.store.transaction(async (db) => {
      const tournament = await this.ownLocked(db, actor.userId, tournamentId);
      await this.gate.assertSportOn(actor, tournament.sport);
      const division = await this.store.divisionById(db, tournamentId, divisionId);
      if (division === null || division.status === 'cancelled') {
        throw new TournamentRejectedError('not_found', 'No such division.');
      }
      if (tournament.status === 'draft') {
        await this.store.deleteDivision(db, divisionId);
        return this.viewOf(db, tournament);
      }
      if (!BEFORE_DRAW.has(tournament.status)) throw transitionRefusal(tournament.status);
      await this.store.advisoryLock(db, divisionLockKey(division.id));
      refunds.push(...(await this.admission.settle(db, division, now, false)).refunds);
      const entries = await this.store.entriesOfDivision(db, division.id);
      if (placesHeld(entries) > 0) {
        throw new TournamentRejectedError(
          'division_has_entries',
          'Entries hold places in this division; it cannot be removed.',
          { placesTaken: placesHeld(entries) },
        );
      }
      for (const entry of entries) {
        if (entry.admission !== 'waitlisted') continue;
        // oxlint-disable-next-line no-await-in-loop -- a handful, in order
        const moved = await this.store.moveAdmission(db, entry.id, ['waitlisted'], 'withdrawn');
        if (moved === null) continue;
        // oxlint-disable-next-line no-await-in-loop -- in order
        refunds.push(...(await this.admission.closeEntry(db, entry.id, { kind: 'full' }, now)));
      }
      await this.store.setDivisionStatus(db, division.id, 'cancelled');
      return this.viewOf(db, tournament);
    });
    await this.payments.executeRefunds(refunds);
    return view;
  }

  /* -------------------------------------------------------------- publish */

  /**
   * `draft → published`: the rules are frozen onto the tournament and the
   * completion grant is written (q1353, q1358). The route spends
   * `tournaments.per_month`; `tournament.create` is asked here, with no grant.
   */
  async publish(
    actor: TournamentActor,
    tournamentId: string,
    now = new Date(),
  ): Promise<TournamentView> {
    await this.gate.assertCan(actor, 'tournament.create');
    return this.store.transaction(async (db) => {
      const tournament = await this.ownDraft(db, actor, tournamentId);
      assertTransition(tournament.status, 'published');
      await this.gate.assertSportOn(actor, tournament.sport);
      const divisions = await this.store.divisionsOf(db, tournamentId);
      if (divisions.length === 0) {
        throw new TournamentRejectedError('no_divisions', 'Add a division before publishing.');
      }
      await this.assertDivisionsWithin(actor, divisions.length);
      const ruleset = await this.store.rulesetById(db, tournament.rulesetId);
      if (ruleset === null || ruleset.status !== 'published') {
        throw new TournamentRejectedError(
          'no_ruleset',
          'The ruleset this tournament names is no longer published; choose another.',
        );
      }
      const settings = TournamentRulesetSettingsSchema.parse(ruleset.settings);
      for (const division of divisions) {
        // oxlint-disable-next-line no-await-in-loop -- the first refusal is the one reported
        await this.assertDivision(db, actor, tournament, division, settings);
      }
      await this.feeBills.assertMayPublish(db, actor.userId, tournament, divisions, now);
      const row = await this.store.moveTournament(db, tournamentId, 'draft', 'published', {
        settings,
        rulesetId: ruleset.id,
        at: now,
      });
      if (row === null) throw transitionRefusal(tournament.status);
      await this.store.insertAudit(db, {
        tournamentId,
        actorUserId: actor.userId,
        action: 'published',
        detail: { rulesetId: ruleset.id, rulesetVersion: ruleset.version },
      });
      return this.viewOf(db, row);
    });
  }

  /* ----------------------------------------------------------------- run */

  async openRegistration(actor: TournamentActor, tournamentId: string): Promise<TournamentView> {
    return this.runMove(actor, tournamentId, 'registration_open', 'registration_opened');
  }

  async closeRegistration(actor: TournamentActor, tournamentId: string): Promise<TournamentView> {
    return this.runMove(actor, tournamentId, 'registration_closed', 'registration_closed');
  }

  /**
   * Any state before `completed` → `cancelled`; ownership alone (see the header).
   * Every entry's money is decided under its division's lock: paid shares are
   * refunded in full (the fee by config), unpaid ones fail (TASK-244c).
   */
  async cancel(
    actor: Pick<TournamentActor, 'userId'>,
    tournamentId: string,
    reason: string | null,
    now = new Date(),
  ): Promise<TournamentView> {
    return this.cancelWith(actor.userId, tournamentId, reason, now, async (db) =>
      this.ownLocked(db, actor.userId, tournamentId),
    );
  }

  /**
   * A Super Admin calls off somebody else's tournament (PRD §12 q1371): the
   * organizer's path — every paid share refunded under its division's lock, the
   * card refunds after the commit, the cancelled notice — with the reason
   * required and an `admin_audit` row committed with the change.
   */
  async adminCancel(
    adminId: string,
    tournamentId: string,
    reason: string,
    now = new Date(),
  ): Promise<TournamentView> {
    return this.cancelWith(
      adminId,
      tournamentId,
      reason,
      now,
      async (db) => {
        const row = await this.store.tournamentById(db, tournamentId, { forUpdate: true });
        if (row === null) throw new TournamentRejectedError('not_found', 'No such tournament.');
        return row;
      },
      async (db, before) => {
        await this.audit.record(
          {
            actorId: adminId,
            action: 'tournament.cancel',
            entityType: 'tournament',
            entityId: tournamentId,
            before: { status: before.status, organizerUserId: before.organizerUserId },
            after: { status: 'cancelled', reason },
          },
          this.store.managerOf(db),
        );
      },
    );
  }

  private async cancelWith(
    actorUserId: string,
    tournamentId: string,
    reason: string | null,
    now: Date,
    lockRow: (db: Db) => Promise<TournamentRow>,
    record?: (db: Db, before: TournamentRow) => Promise<void>,
  ): Promise<TournamentView> {
    const decision = await this.payments.cancellationDecision();
    const refunds: string[] = [];
    const view = await this.store.transaction(async (db) => {
      const tournament = await lockRow(db);
      assertTransition(tournament.status, 'cancelled');
      const row = await this.store.moveTournament(db, tournamentId, tournament.status, 'cancelled');
      if (row === null) throw transitionRefusal(tournament.status);
      let paidShares = 0;
      for (const division of await this.store.divisionsOf(db, tournamentId)) {
        // oxlint-disable-next-line no-await-in-loop -- a handful of divisions
        await this.store.setDivisionStatus(db, division.id, 'cancelled');
        // oxlint-disable-next-line no-await-in-loop -- under each division's lock in turn
        await this.store.advisoryLock(db, divisionLockKey(division.id));
        // oxlint-disable-next-line no-await-in-loop -- a division's entries, in order
        for (const entry of await this.store.entriesOfDivision(db, division.id)) {
          if (entry.payment === 'not_required') continue;
          // oxlint-disable-next-line no-await-in-loop -- one or two shares an entry
          const shares = await this.store.paymentsOf(db, [entry.id]);
          paidShares += shares.filter((share) => share.status === 'paid').length;
          // oxlint-disable-next-line no-await-in-loop -- one or two shares an entry
          refunds.push(...(await this.admission.closeEntry(db, entry.id, decision, now)));
        }
      }
      await this.store.insertAudit(db, {
        tournamentId,
        actorUserId,
        action: 'cancelled',
        reason,
        ...(refunds.length === 0 ? {} : { detail: { cardRefunds: refunds.length } }),
      });
      if (record !== undefined) await record(db, tournament);
      return { view: await this.viewOf(db, row), refunded: paidShares > 0 };
    });
    await this.payments.executeRefunds(refunds);
    await this.notifier.send([
      { kind: 'cancelled', tournamentId, reason, refunded: view.refunded },
    ]);
    return view.view;
  }

  /**
   * `registration_closed → draw_locked`: every active division draws its
   * confirmed entries into stages and matches with the engine (`TRN-3`), under
   * each division's lock so no admission moves while it is read.
   */
  async lockDraw(
    actor: TournamentActor,
    tournamentId: string,
    now = new Date(),
  ): Promise<TournamentView> {
    const refunds: string[] = [];
    const view = await this.store.transaction(async (db) => {
      const tournament = await this.ownLocked(db, actor.userId, tournamentId);
      await this.gate.assertMayRun(actor, tournament);
      assertTransition(tournament.status, 'draw_locked');
      const divisions = (await this.store.divisionsOf(db, tournamentId)).filter(
        (division) => division.status === 'active',
      );
      for (const division of divisions) {
        // oxlint-disable-next-line no-await-in-loop -- divisions draw one after another
        refunds.push(...(await this.drawDivision(db, division, now)));
      }
      const row = await this.store.moveTournament(
        db,
        tournamentId,
        tournament.status,
        'draw_locked',
      );
      if (row === null) throw transitionRefusal(tournament.status);
      await this.store.insertAudit(db, {
        tournamentId,
        actorUserId: actor.userId,
        action: 'draw_locked',
        detail: { divisions: divisions.length },
      });
      return this.viewOf(db, row);
    });
    await this.payments.executeRefunds(refunds);
    await this.notifier.send([{ kind: 'draw_published', tournamentId }]);
    return view;
  }

  /** Set (or clear) an entry's manual seed before the draw locks. */
  async setSeed(
    actor: TournamentActor,
    tournamentId: string,
    entryId: string,
    seed: number | null,
  ): Promise<TournamentEntryView> {
    return this.store.transaction(async (db) => {
      const tournament = await this.ownLocked(db, actor.userId, tournamentId);
      await this.gate.assertMayRun(actor, tournament);
      if (!['published', 'registration_open', 'registration_closed'].includes(tournament.status)) {
        throw transitionRefusal(tournament.status);
      }
      const entry = await this.store.entryInTournament(db, tournamentId, entryId);
      if (entry === null) throw new TournamentRejectedError('not_found', 'No such entry.');
      await this.store.setSeed(db, entryId, seed);
      await this.store.insertAudit(db, {
        tournamentId,
        actorUserId: actor.userId,
        action: 'seed_set',
        entryId,
        detail: { seed },
      });
      const members = await this.store.membersOf(db, [entryId]);
      return entryView({ ...entry, seed }, members, tournamentId);
    });
  }

  async addStaff(
    actor: TournamentActor,
    tournamentId: string,
    userId: string,
    role: TournamentStaffRole,
  ): Promise<TournamentStaffView[]> {
    return this.store.transaction(async (db) => {
      const tournament = await this.ownLocked(db, actor.userId, tournamentId);
      await this.gate.assertMayRun(actor, tournament);
      assertNotOver(tournament.status);
      await this.store.upsertStaff(db, { tournamentId, userId, role, createdBy: actor.userId });
      await this.store.insertAudit(db, {
        tournamentId,
        actorUserId: actor.userId,
        action: 'staff_added',
        detail: { userId, role },
      });
      return (await this.store.staffOf(db, tournamentId)).map(staffView);
    });
  }

  async removeStaff(
    actor: TournamentActor,
    tournamentId: string,
    userId: string,
  ): Promise<TournamentStaffView[]> {
    return this.store.transaction(async (db) => {
      const tournament = await this.ownLocked(db, actor.userId, tournamentId);
      await this.gate.assertMayRun(actor, tournament);
      const removed = await this.store.deleteStaff(db, tournamentId, userId);
      if (!removed) throw new TournamentRejectedError('not_found', 'No such staff member.');
      await this.store.insertAudit(db, {
        tournamentId,
        actorUserId: actor.userId,
        action: 'staff_removed',
        detail: { userId },
      });
      return (await this.store.staffOf(db, tournamentId)).map(staffView);
    });
  }

  /* ---------------------------------------------------------------- reads */

  async manage(userId: string, tournamentId: string): Promise<TournamentManageView> {
    const db = this.store.pool;
    const tournament = await this.store.tournamentById(db, tournamentId);
    if (tournament === null || tournament.organizerUserId !== userId) {
      throw new TournamentRejectedError('not_found', 'No such tournament.');
    }
    const divisions = await this.store.divisionsOf(db, tournamentId);
    const entries = (
      await Promise.all(
        divisions.map(async (division) => this.store.entriesOfDivision(db, division.id)),
      )
    ).flat();
    const ids = entries.map((entry) => entry.id);
    const [members, payments] = await Promise.all([
      this.store.membersOf(db, ids),
      this.store.paymentsOf(db, ids),
    ]);
    return {
      tournament: await this.viewOf(db, tournament),
      entries: entries.map((entry) => entryView(entry, members, tournamentId, payments)),
      staff: (await this.store.staffOf(db, tournamentId)).map(staffView),
    };
  }

  async listMine(
    userId: string,
    limit: number,
    offset: number,
  ): Promise<{
    readonly items: TournamentView[];
    readonly total: number;
  }> {
    const db = this.store.pool;
    const page = await this.store.listTournaments(db, { organizerUserId: userId, limit, offset });
    return {
      items: await Promise.all(page.items.map(async (row) => this.viewOf(db, row))),
      total: page.total,
    };
  }

  /* ------------------------------------------------------------- helpers */

  private async runMove(
    actor: TournamentActor,
    tournamentId: string,
    to: TournamentStatus,
    action: 'registration_opened' | 'registration_closed',
  ): Promise<TournamentView> {
    return this.store.transaction(async (db) => {
      const tournament = await this.ownLocked(db, actor.userId, tournamentId);
      await this.gate.assertMayRun(actor, tournament);
      assertTransition(tournament.status, to);
      const row = await this.store.moveTournament(db, tournamentId, tournament.status, to);
      if (row === null) throw transitionRefusal(tournament.status);
      await this.store.insertAudit(db, { tournamentId, actorUserId: actor.userId, action });
      return this.viewOf(db, row);
    });
  }

  /** Draws one division; answers the card shares to refund after the commit (TASK-244c). */
  private async drawDivision(db: Db, division: DivisionRow, now: Date): Promise<string[]> {
    await this.store.advisoryLock(db, divisionLockKey(division.id));
    // Settle lapsed invitations and offers first; nothing is offered once the draw is made.
    const refunds = [...(await this.admission.settle(db, division, now, false)).refunds];
    // TASK-244c: an entry still waiting for payment is not drawn and cannot be drawn later,
    // so its hold ends here and anything already paid on it goes back in full.
    for (const entry of await this.store.entriesOfDivision(db, division.id)) {
      if (entry.admission !== 'pending_payment') continue;
      // oxlint-disable-next-line no-await-in-loop -- a handful, in order
      const moved = await this.store.moveAdmission(db, entry.id, ['pending_payment'], 'withdrawn');
      if (moved === null) continue;
      // oxlint-disable-next-line no-await-in-loop -- in order
      refunds.push(...(await this.admission.closeEntry(db, entry.id, { kind: 'full' }, now)));
    }
    const confirmed = (await this.store.entriesOfDivision(db, division.id)).filter(
      (entry) => entry.admission === 'confirmed',
    );
    if (confirmed.length < 2) {
      throw new TournamentRejectedError(
        'too_few_entries',
        'A division needs two confirmed entries to draw.',
        { divisionId: division.id, confirmed: confirmed.length },
      );
    }
    const order = seedOrder(confirmed);
    const options: DrawOptions = {
      seeded: confirmed.filter((entry) => entry.seed !== null).length,
      lotSeed: randomUUID(),
    };
    if (seedingOf(division.formatSettings) === 'usta') {
      const problem = ustaSeedProblem(order.length, options.seeded);
      if (problem !== null) {
        throw new TournamentRejectedError(
          'invalid_seed_count',
          'A USTA draw seeds a power of two entries, at most one per three entrants and 16.',
          { divisionId: division.id, seeded: options.seeded, max: problem.max },
        );
      }
    }
    const stages = drawOrRefuse(division, order.length, options);
    for (const [index, entryId] of order.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- the draw seed is written once per entry
      await this.store.setSeed(db, entryId, index + 1);
    }
    for (const stage of stages) {
      // oxlint-disable-next-line no-await-in-loop -- stages in order
      const row = await this.store.insertStage(db, {
        divisionId: division.id,
        ordinal: stage.ordinal,
        kind: stage.kind,
        settings: stage.settings,
        status: stage.status,
      });
      // oxlint-disable-next-line no-await-in-loop -- one insert per stage
      await this.store.insertMatches(
        db,
        row.id,
        stage.matches.map((match) => ({
          pool: match.pool,
          bracket: match.bracket,
          round: match.round,
          slot: match.slot,
          entryA: entryOfSource(match.sourceA, order),
          entryB: entryOfSource(match.sourceB, order),
          sourceA: match.sourceA,
          sourceB: match.sourceB,
          thirdPlace: match.thirdPlace,
        })),
      );
    }
    await this.store.setDivisionStatus(db, division.id, 'drawn');
    return refunds;
  }

  /** The ruleset a draft plays under: the one named, or the sport's newest published. */
  private async rulesetFor(db: Db, sport: TournamentSport, rulesetId?: string) {
    const ruleset =
      rulesetId === undefined
        ? await this.store.latestPublishedRuleset(db, sport)
        : await this.store.rulesetById(db, rulesetId);
    if (ruleset === null || ruleset.sport !== sport || ruleset.status !== 'published') {
      throw new TournamentRejectedError('no_ruleset', 'No published ruleset for this sport.', {
        sport,
      });
    }
    return ruleset;
  }

  /**
   * A division is legal under its ruleset (entry kind, format), its format
   * settings draw, its capacity is within `tournament.max_entrants`, and a fee
   * needs `tournament.paid_entry` and a rail the region offers (TASK-244c).
   */
  private async assertDivision(
    db: Db,
    actor: TournamentActor,
    tournament: TournamentRow,
    division: DivisionInput,
    known?: TournamentRulesetSettings,
  ): Promise<TournamentRulesetSettings> {
    let settings = known;
    if (settings === undefined) {
      const ruleset = await this.store.rulesetById(db, tournament.rulesetId);
      if (ruleset === null) throw new TournamentRejectedError('no_ruleset', 'No ruleset.');
      settings = TournamentRulesetSettingsSchema.parse(ruleset.settings);
    }
    // TASK-246 (q1383): a team division is offered only by a team sport's ruleset.
    const entryKinds: readonly TournamentEntryKind[] = settings.entryKinds;
    // TASK-247: golf and bowling offer `aggregate` only; every other sport the match formats.
    const formats: readonly TournamentFormat[] = settings.formats;
    // TASK-247b (q1408): golf pairs each format with its entry kinds — stroke play for
    // singles and scramble teams, a match-play knockout for singles and four-ball sides.
    const fits =
      settings.sport === 'golf'
        ? golfDivisionFits(settings, division.format, division.entryKind)
        : entryKinds.includes(division.entryKind) && formats.includes(division.format);
    if (!fits) {
      throw new TournamentRejectedError(
        'ruleset_mismatch',
        'This ruleset does not offer that entry kind or format.',
        { entryKind: division.entryKind, format: division.format },
      );
    }
    // TASK-248 (q1396): Swiss ships behind its own flag, asked beside the sport's.
    if (division.format === 'swiss') await this.gate.assertFeatureOn(actor, 'tournaments_swiss');
    // TASK-248a (q1420): rotating partners too, and only over individuals.
    if (division.format === 'rotating_partners') {
      await this.gate.assertFeatureOn(actor, 'tournaments_rotating');
    }
    const kindProblem = formatEntryKindProblem(division.format, division.entryKind);
    if (kindProblem !== null) {
      throw new TournamentRejectedError(
        'ruleset_mismatch',
        'Rotating partners registers individuals: choose singles entries.',
        { entryKind: division.entryKind, format: division.format, problem: kindProblem },
      );
    }
    const problem = formatSettingsProblem(
      division.format,
      division.formatSettings,
      division.capacity,
    );
    if (problem !== null) {
      throw new TournamentRejectedError(
        'invalid_format_settings',
        'These draw settings do not fit.',
        {
          problem,
        },
      );
    }
    // TASK-245b (q1440): a table tennis team division names its tie system, behind its flag.
    const tieProblem = teamTieSettingsProblem({
      sport: settings.sport,
      entryKind: division.entryKind,
      teamTie: division.formatSettings.teamTie,
    });
    if (tieProblem !== null) {
      throw new TournamentRejectedError(
        'invalid_format_settings',
        'These draw settings do not fit.',
        { problem: tieProblem },
      );
    }
    if (division.formatSettings.teamTie !== undefined) {
      await this.gate.assertFeatureOn(actor, 'tournaments_team_ties');
    }
    const ceiling = await this.gate.limitOf(actor, 'tournament.max_entrants');
    if (ceiling !== null && division.capacity > ceiling) {
      throw new TournamentRejectedError(
        'capacity_over_limit',
        'Your plan caps a division’s entries.',
        {
          limit: ceiling,
        },
      );
    }
    if (division.entryFeeMinor > 0) {
      await this.gate.assertCan(actor, 'tournament.paid_entry');
      const rails = await this.payments.railsFor(tournament);
      if (rails.length === 0) {
        throw new TournamentRejectedError(
          'rail_unavailable',
          'Entry fees cannot be taken in this region yet; set the entry fee to 0.',
        );
      }
    }
    return settings;
  }

  private async assertDivisionsWithin(actor: TournamentActor, count: number): Promise<void> {
    const ceiling = await this.gate.limitOf(actor, 'tournament.divisions_max');
    if (ceiling !== null && count > ceiling) {
      throw new TournamentRejectedError('divisions_over_limit', 'Your plan caps the divisions.', {
        limit: ceiling,
      });
    }
  }

  private async ownLocked(db: Db, userId: string, tournamentId: string): Promise<TournamentRow> {
    const row = await this.store.tournamentById(db, tournamentId, { forUpdate: true });
    if (row === null || row.organizerUserId !== userId) {
      throw new TournamentRejectedError('not_found', 'No such tournament.');
    }
    return row;
  }

  private async ownDraft(
    db: Db,
    actor: TournamentActor,
    tournamentId: string,
  ): Promise<TournamentRow> {
    const row = await this.ownLocked(db, actor.userId, tournamentId);
    if (row.status !== 'draft') throw transitionRefusal(row.status);
    return row;
  }

  private async viewOf(db: Db, row: TournamentRow): Promise<TournamentView> {
    const [divisions, counts, organizerName] = await Promise.all([
      this.store.divisionsOf(db, row.id),
      this.store.divisionCounts(db, row.id),
      organizerNameOf(this.names, row),
    ]);
    return tournamentView(row, divisions, counts, organizerName);
  }

  /**
   * TASK-244i (q1367): after publish and before the draw, a division may change
   * its name and raise or lower its capacity — never below the places held,
   * counted under the division's lock. Anything else (entry kind, format, fee,
   * draw settings) was what players registered for and is refused.
   */
  private async updatePublishedDivision(
    db: Db,
    actor: TournamentActor,
    tournament: TournamentRow,
    divisionId: string,
    patch: DivisionPatchInput,
    notices: TournamentNotice[],
  ): Promise<TournamentView> {
    if (!BEFORE_DRAW.has(tournament.status)) throw transitionRefusal(tournament.status);
    await this.gate.assertSportOn(actor, tournament.sport);
    const changed = Object.entries(patch).filter(
      ([key, value]) =>
        value !== undefined &&
        !(key === 'formatSettings' && Object.keys(value as object).length === 0),
    );
    const locked = changed.map(([key]) => key).filter((key) => !SAFE_AFTER_PUBLISH.has(key));
    if (locked.length > 0) {
      throw new TournamentRejectedError(
        'division_locked',
        'Once published, a division changes only its name and capacity.',
        { fields: locked },
      );
    }
    const current = await this.store.divisionById(db, tournament.id, divisionId);
    if (current === null || current.status !== 'active') {
      throw new TournamentRejectedError('not_found', 'No such division.');
    }
    await this.store.advisoryLock(db, divisionLockKey(current.id));
    if (patch.capacity !== undefined) {
      const held = placesHeld(await this.store.entriesOfDivision(db, current.id));
      if (patch.capacity < held) {
        throw new TournamentRejectedError(
          'capacity_below_held',
          'Capacity cannot go below the places already held.',
          { placesTaken: held },
        );
      }
      const problem = formatSettingsProblem(current.format, current.formatSettings, patch.capacity);
      if (problem !== null) {
        throw new TournamentRejectedError(
          'invalid_format_settings',
          'These draw settings do not fit.',
          {
            problem,
          },
        );
      }
      const ceiling = await this.gate.limitOf(actor, 'tournament.max_entrants');
      if (ceiling !== null && patch.capacity > ceiling) {
        throw new TournamentRejectedError(
          'capacity_over_limit',
          'Your plan caps a division’s entries.',
          {
            limit: ceiling,
          },
        );
      }
    }
    await this.store.updateDivision(db, divisionId, {
      ...(patch.name === undefined ? {} : { name: patch.name }),
      ...(patch.capacity === undefined ? {} : { capacity: patch.capacity }),
    });
    if (patch.capacity !== undefined && patch.capacity > current.capacity) {
      // A raised capacity frees places: the waitlist is offered them now, announced after
      // the commit. Before registration opens nobody is waitlisted, so nothing moves.
      const settled = await this.admission.settle(
        db,
        { id: current.id, capacity: patch.capacity },
        new Date(),
        offersPlaces(tournament.status),
      );
      for (const entryId of settled.offered) {
        notices.push({ kind: 'waitlist_offer', tournamentId: tournament.id, entryId });
      }
      // Refunds a raise could decide (a lapse found on the way) are retried by the sweep.
    }
    return this.viewOf(db, tournament);
  }
}

function drawOrRefuse(
  division: DivisionRow,
  entrants: number,
  options: DrawOptions,
): PlannedStage[] {
  try {
    return planDivisionDraw(division.format, division.formatSettings, entrants, options);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    throw new TournamentRejectedError(
      'invalid_format_settings',
      'These pools cannot be drawn with this many entries.',
      { divisionId: division.id, confirmed: entrants },
    );
  }
}

/**
 * How many players one entry of a division fields: 1 or 2, or for a team the
 * ruleset's `rosterMin` (TASK-246, q1383).
 */
function divisionTeamSize(kind: TournamentEntryKind, settings: TournamentRulesetSettings): number {
  if (kind !== 'team') return teamSizeOf(kind);
  return teamRulesOf(settings)?.rosterMin ?? 1;
}

function assertWindow(startsAt: Date, endsAt: Date): void {
  if (endsAt.getTime() < startsAt.getTime()) {
    throw new TournamentRejectedError('window_invalid', 'A tournament ends after it starts.');
  }
}

function assertTransition(from: TournamentStatus, to: TournamentStatus): void {
  if (!canTransition(TOURNAMENT_TRANSITIONS, from, to)) throw transitionRefusal(from);
}

function assertNotOver(status: TournamentStatus): void {
  if (status === 'completed' || status === 'cancelled' || status === 'archived') {
    throw transitionRefusal(status);
  }
}

function transitionRefusal(status: TournamentStatus): TournamentRejectedError {
  return new TournamentRejectedError('transition', 'The tournament cannot do that now.', {
    status,
  });
}
