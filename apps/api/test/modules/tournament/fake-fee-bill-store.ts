/**
 * `TournamentFeeBillStore` in memory (TASK-244h), reading the tournaments and
 * shares of a `FakeTournamentStore` the way the SQL joins them: a bill sums the
 * fees of offline shares that ended `paid`, is written once per tournament,
 * and is claimed with a lease. The SQL itself is the integration suite's.
 */

import { randomUUID } from 'node:crypto';

import type { TournamentFeeBillStatus, TournamentOrganizerStanding } from '@jeiger/contracts';

import type { Db } from '../../../src/modules/tournament/tournament.store.js';
import type {
  FeeBillPatch,
  FeeBillRow,
  TournamentFeeBillStore,
} from '../../../src/modules/tournament/tournament-fee-bill.store.js';
import type { FakeTournamentStore } from './fake-tournament-store.js';

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

interface StoredBill extends Omit<Mutable<FeeBillRow>, 'tournamentTitle' | 'region'> {
  claimedUntil: Date | null;
}

export class FakeFeeBillStore {
  readonly bills = new Map<string, StoredBill>();
  readonly standings = new Map<string, TournamentOrganizerStanding>();

  constructor(private readonly tournaments: FakeTournamentStore) {}

  get pool(): Db {
    return this.tournaments.pool;
  }

  asStore(): TournamentFeeBillStore {
    return this as unknown as TournamentFeeBillStore;
  }

  async transaction<T>(run: (db: Db) => Promise<T>): Promise<T> {
    return this.tournaments.transaction(run);
  }

  managerOf(db: Db): Db {
    return db;
  }

  private view(bill: StoredBill): FeeBillRow {
    const tournament = this.tournaments.tournaments.get(bill.tournamentId);
    const { claimedUntil: _claimed, ...row } = bill;
    return { ...row, tournamentTitle: tournament?.title ?? '', region: tournament?.region ?? '' };
  }

  async tournamentsToBill(_db: Db, now: Date, limit: number): Promise<string[]> {
    const billed = new Set([...this.bills.values()].map((bill) => bill.tournamentId));
    return [...this.tournaments.tournaments.values()]
      .filter(
        (t) =>
          t.status !== 'draft' &&
          (t.endsAt.getTime() <= now.getTime() || t.status === 'cancelled') &&
          !billed.has(t.id) &&
          ![...this.tournaments.payments.values()].some((p) => {
            const entry = this.tournaments.entries.get(p.entryId);
            return (
              p.tournamentId === t.id &&
              p.rail === 'offline' &&
              p.closedAt === null &&
              (p.status === 'pending' || p.status === 'paid') &&
              (entry?.admission === 'withdrawn' ||
                entry?.admission === 'disqualified' ||
                t.status === 'cancelled')
            );
          }),
      )
      .slice(0, limit)
      .map((t) => t.id);
  }

  async writeBill(db: Db, tournamentId: string, now: Date): Promise<FeeBillRow | null> {
    const tournament = this.tournaments.tournaments.get(tournamentId);
    if (tournament === undefined) return null;
    if ([...this.bills.values()].some((bill) => bill.tournamentId === tournamentId)) return null;
    const amount = [...this.tournaments.payments.values()]
      .filter((p) => p.tournamentId === tournamentId && p.rail === 'offline' && p.status === 'paid')
      .reduce((sum, p) => sum + p.feeMinor - p.feeRefundedMinor, 0);
    const bill: StoredBill = {
      id: randomUUID(),
      tournamentId,
      organizerUserId: tournament.organizerUserId,
      currency: tournament.currency,
      amountMinor: amount,
      status: amount === 0 ? 'none' : 'pending',
      attempts: 0,
      nextAttemptAt: amount === 0 ? null : now,
      transactionId: null,
      paidAt: null,
      waivedBy: null,
      waivedReason: null,
      createdAt: now,
      updatedAt: now,
      claimedUntil: null,
    };
    this.bills.set(bill.id, bill);
    return this.billById(db, bill.id);
  }

  async billById(_db: Db, id: string): Promise<FeeBillRow | null> {
    const bill = this.bills.get(id);
    return bill === undefined ? null : this.view(bill);
  }

  async billOfTournament(_db: Db, tournamentId: string): Promise<FeeBillRow | null> {
    const bill = [...this.bills.values()].find((row) => row.tournamentId === tournamentId);
    return bill === undefined ? null : this.view(bill);
  }

  async billsOf(_db: Db, organizerUserId: string): Promise<FeeBillRow[]> {
    return [...this.bills.values()]
      .filter((bill) => bill.organizerUserId === organizerUserId)
      .toSorted((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .map((bill) => this.view(bill));
  }

  async dueBills(_db: Db, now: Date, limit: number): Promise<FeeBillRow[]> {
    return [...this.bills.values()]
      .filter(
        (bill) =>
          bill.status === 'pending' &&
          bill.nextAttemptAt !== null &&
          bill.nextAttemptAt.getTime() <= now.getTime() &&
          (bill.claimedUntil === null || bill.claimedUntil.getTime() <= now.getTime()),
      )
      .slice(0, limit)
      .map((bill) => this.view(bill));
  }

  async claim(
    db: Db,
    id: string,
    statuses: readonly TournamentFeeBillStatus[],
    now: Date,
    leaseUntil: Date,
  ): Promise<FeeBillRow | null> {
    const bill = this.bills.get(id);
    if (bill === undefined || !statuses.includes(bill.status)) return null;
    if (bill.claimedUntil !== null && bill.claimedUntil.getTime() > now.getTime()) return null;
    bill.claimedUntil = leaseUntil;
    return this.billById(db, id);
  }

  async settle(db: Db, id: string, patch: FeeBillPatch): Promise<FeeBillRow | null> {
    const bill = this.bills.get(id);
    if (bill === undefined) return null;
    if (patch.status !== undefined) bill.status = patch.status;
    if (patch.transactionId !== undefined) bill.transactionId = patch.transactionId;
    if (patch.nextAttemptAt !== undefined) bill.nextAttemptAt = patch.nextAttemptAt;
    if (patch.paidAt !== undefined) bill.paidAt = bill.paidAt ?? patch.paidAt;
    bill.attempts += patch.attemptsDelta ?? 0;
    bill.claimedUntil = null;
    return this.billById(db, id);
  }

  async waive(db: Db, id: string, adminId: string, reason: string): Promise<FeeBillRow | null> {
    const bill = this.bills.get(id);
    if (bill === undefined) return null;
    if ((bill.status !== 'pending' && bill.status !== 'failed') || bill.transactionId !== null) {
      return null;
    }
    bill.status = 'waived';
    bill.waivedBy = adminId;
    bill.waivedReason = reason;
    bill.nextAttemptAt = null;
    bill.claimedUntil = null;
    return this.billById(db, id);
  }

  async hasFailedBills(_db: Db, organizerUserId: string): Promise<boolean> {
    return [...this.bills.values()].some(
      (bill) => bill.organizerUserId === organizerUserId && bill.status === 'failed',
    );
  }

  async standingOf(_db: Db, userId: string): Promise<TournamentOrganizerStanding> {
    return this.standings.get(userId) ?? 'good';
  }

  async setStanding(_db: Db, userId: string, standing: TournamentOrganizerStanding): Promise<void> {
    this.standings.set(userId, standing);
  }

  async forgetOrganizer(_db: Db, userId: string): Promise<number> {
    let changed = 0;
    for (const bill of this.bills.values()) {
      if (bill.organizerUserId === userId) {
        bill.organizerUserId = null;
        changed += 1;
      }
      if (bill.waivedBy === userId) bill.waivedBy = null;
    }
    return changed;
  }

  async deleteStanding(_db: Db, userId: string): Promise<number> {
    return this.standings.delete(userId) ? 1 : 0;
  }
}
