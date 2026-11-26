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
 * plan, must never leave an organizer unable to call one off.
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
 */

import { Injectable } from '@nestjs/common';
import {
  TOURNAMENT_TRANSITIONS,
  TournamentRulesetSettingsSchema,
  canTransition,
  formatSettingsProblem,
  teamSizeOf,
  type TournamentEntryKind,
  type TournamentEntryView,
  type TournamentFeePayer,
  type TournamentFormat,
  type TournamentFormatSettings,
  type TournamentRulesetSettings,
  type TournamentSport,
  type TournamentStaffRole,
  type TournamentStaffView,
  type TournamentStatus,
  type TournamentView,
} from '@jeiger/contracts';

import { TournamentRejectedError } from './tournament.errors.js';
import {
  TournamentStore,
  divisionLockKey,
  type Db,
  type DivisionRow,
  type TournamentDraftPatch,
  type TournamentRow,
} from './tournament.store.js';
import { TournamentAdmissionService } from './tournament-admission.service.js';
import { TournamentFeeBillService } from './tournament-fee-bill.service.js';
import {
  entryOfSource,
  planDivisionDraw,
  seedOrder,
  type PlannedStage,
} from './tournament-draw.js';
import { TournamentGate, type TournamentActor } from './tournament-gate.service.js';
import { TournamentPaymentService } from './tournament-payment.service.js';
import { entryView, staffView, tournamentView } from './tournament-views.js';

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
 * numbers nobody re-sent, so a division that stops having pools stops naming them.
 */
export function mergeFormatSettings(
  current: Pick<DivisionRow, 'format' | 'formatSettings'>,
  patch: DivisionPatchInput,
): TournamentFormatSettings {
  const format = patch.format ?? current.format;
  const base: TournamentFormatSettings =
    format === 'pools_knockout'
      ? current.formatSettings
      : { ...current.formatSettings, pools: null, qualifiersPerPool: null };
  return { ...base, ...patch.formatSettings };
}

/** A tournament as its organizer manages it: the tournament, every entry, the staff. */
export interface TournamentManageView {
  readonly tournament: TournamentView;
  readonly entries: readonly TournamentEntryView[];
  readonly staff: readonly TournamentStaffView[];
}

@Injectable()
export class TournamentOrganizerService {
  constructor(
    private readonly store: TournamentStore,
    private readonly gate: TournamentGate,
    private readonly admission: TournamentAdmissionService,
    private readonly payments: TournamentPaymentService,
    private readonly feeBills: TournamentFeeBillService,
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
      await this.assertDivision(db, actor, tournament, input);
      await this.store.insertDivision(db, {
        tournamentId,
        name: input.name,
        entryKind: input.entryKind,
        teamSize: teamSizeOf(input.entryKind === 'singles' ? 'singles' : 'doubles'),
        format: input.format,
        formatSettings: input.formatSettings,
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
    return this.store.transaction(async (db) => {
      const tournament = await this.ownDraft(db, actor, tournamentId);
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
      await this.assertDivision(db, actor, tournament, next);
      await this.store.updateDivision(db, divisionId, {
        ...next,
        teamSize: teamSizeOf(next.entryKind === 'singles' ? 'singles' : 'doubles'),
      });
      return this.viewOf(db, tournament);
    });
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
    const decision = await this.payments.cancellationDecision();
    const refunds: string[] = [];
    const view = await this.store.transaction(async (db) => {
      const tournament = await this.ownLocked(db, actor.userId, tournamentId);
      assertTransition(tournament.status, 'cancelled');
      const row = await this.store.moveTournament(db, tournamentId, tournament.status, 'cancelled');
      if (row === null) throw transitionRefusal(tournament.status);
      for (const division of await this.store.divisionsOf(db, tournamentId)) {
        // oxlint-disable-next-line no-await-in-loop -- a handful of divisions
        await this.store.setDivisionStatus(db, division.id, 'cancelled');
        // oxlint-disable-next-line no-await-in-loop -- under each division's lock in turn
        await this.store.advisoryLock(db, divisionLockKey(division.id));
        // oxlint-disable-next-line no-await-in-loop -- a division's entries, in order
        for (const entry of await this.store.entriesOfDivision(db, division.id)) {
          if (entry.payment === 'not_required') continue;
          // oxlint-disable-next-line no-await-in-loop -- one or two shares an entry
          refunds.push(...(await this.admission.closeEntry(db, entry.id, decision, now)));
        }
      }
      await this.store.insertAudit(db, {
        tournamentId,
        actorUserId: actor.userId,
        action: 'cancelled',
        reason,
        ...(refunds.length === 0 ? {} : { detail: { cardRefunds: refunds.length } }),
      });
      return this.viewOf(db, row);
    });
    await this.payments.executeRefunds(refunds);
    return view;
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
    const stages = drawOrRefuse(division, order.length);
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
  ): Promise<void> {
    let settings = known;
    if (settings === undefined) {
      const ruleset = await this.store.rulesetById(db, tournament.rulesetId);
      if (ruleset === null) throw new TournamentRejectedError('no_ruleset', 'No ruleset.');
      settings = TournamentRulesetSettingsSchema.parse(ruleset.settings);
    }
    if (
      division.entryKind === 'team' ||
      !settings.entryKinds.includes(division.entryKind) ||
      !settings.formats.includes(division.format)
    ) {
      throw new TournamentRejectedError(
        'ruleset_mismatch',
        'This ruleset does not offer that entry kind or format.',
        { entryKind: division.entryKind, format: division.format },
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
    const [divisions, counts] = await Promise.all([
      this.store.divisionsOf(db, row.id),
      this.store.divisionCounts(db, row.id),
    ]);
    return tournamentView(row, divisions, counts);
  }
}

function drawOrRefuse(division: DivisionRow, entrants: number): PlannedStage[] {
  try {
    return planDivisionDraw(division.format, division.formatSettings, entrants);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    throw new TournamentRejectedError(
      'invalid_format_settings',
      'These pools cannot be drawn with this many entries.',
      { divisionId: division.id, confirmed: entrants },
    );
  }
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
