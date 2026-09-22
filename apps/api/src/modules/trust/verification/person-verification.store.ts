/**
 * Every statement against `person_verifications` and `location_spoof_findings`
 * (P70 · `VER-1`, `GEO-3`). Nothing outside `modules/trust` reaches either.
 *
 * Every method takes an optional `EntityManager` so a decision, its audit row
 * and its lock share one transaction.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager, In, QueryFailedError, type Repository } from 'typeorm';
import {
  OPEN_VERIFICATION_STATUSES,
  type PersonVerificationKind,
  type PersonVerificationStatus,
} from '@jeiger/contracts';

import { LocationSpoofFindingRow, PersonVerificationRow } from './person-verification.entity.js';

/** PostgreSQL's unique-violation code. */
const UNIQUE_VIOLATION = '23505';

export type NewPersonVerification = Pick<
  PersonVerificationRow,
  'userId' | 'kind' | 'status' | 'provider'
> &
  Partial<
    Pick<
      PersonVerificationRow,
      'id' | 'selfieMediaId' | 'providerSessionId' | 'signals' | 'documentType'
    >
  >;

export type PersonVerificationPatch = Partial<
  Pick<
    PersonVerificationRow,
    | 'status'
    | 'compareScore'
    | 'underageSuspected'
    | 'signals'
    | 'documentType'
    | 'documentCountry'
    | 'rejectionCode'
    | 'note'
    | 'decidedBy'
    | 'decidedAt'
    | 'revokedAt'
    | 'revokedBy'
    | 'caseId'
  >
>;

/** The one open attempt of this kind already exists (`person_verifications_open_unique`). */
export class OpenAttemptExistsError extends Error {
  constructor() {
    super('An attempt of this kind is already open.');
    this.name = 'OpenAttemptExistsError';
  }
}

export interface NewSpoofFinding {
  readonly userId: string;
  readonly findingDay: string;
  readonly signals: readonly string[];
  readonly score: number;
  readonly speedKmh: number | null;
  readonly ipDistanceKm: number | null;
}

@Injectable()
export class PersonVerificationStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /* --------------------------------------------------------- attempts */

  async insert(
    input: NewPersonVerification,
    manager?: EntityManager,
  ): Promise<PersonVerificationRow> {
    const repository = this.attempts(manager);
    try {
      return await repository.save(repository.create({ signals: [], ...input }));
    } catch (error) {
      if (
        error instanceof QueryFailedError &&
        (error.driverError as { code?: string }).code === UNIQUE_VIOLATION
      ) {
        throw new OpenAttemptExistsError();
      }
      throw error;
    }
  }

  async findById(id: string, manager?: EntityManager): Promise<PersonVerificationRow | null> {
    return this.attempts(manager).findOne({ where: { id } });
  }

  /** Lock one attempt for a decision. Only inside a transaction. */
  async lockById(id: string, manager: EntityManager): Promise<PersonVerificationRow | null> {
    return manager
      .getRepository(PersonVerificationRow)
      .createQueryBuilder('attempt')
      .setLock('pessimistic_write')
      .where('attempt.id = :id', { id })
      .getOne();
  }

  /** Lock the attempt a provider session belongs to. */
  async lockBySession(
    provider: string,
    sessionId: string,
    manager: EntityManager,
  ): Promise<PersonVerificationRow | null> {
    return manager
      .getRepository(PersonVerificationRow)
      .createQueryBuilder('attempt')
      .setLock('pessimistic_write')
      .where('attempt.provider = :provider AND attempt.provider_session_id = :sessionId', {
        provider,
        sessionId,
      })
      .getOne();
  }

  /** Lock the approved attempt of one kind, the one a re-verification revokes. */
  async lockApproved(
    userId: string,
    kind: PersonVerificationKind,
    manager: EntityManager,
  ): Promise<PersonVerificationRow | null> {
    return manager
      .getRepository(PersonVerificationRow)
      .createQueryBuilder('attempt')
      .setLock('pessimistic_write')
      .where('attempt.user_id = :userId AND attempt.kind = :kind AND attempt.status = :status', {
        userId,
        kind,
        status: 'approved',
      })
      .orderBy('attempt.decided_at', 'DESC')
      .getOne();
  }

  async update(id: string, patch: PersonVerificationPatch, manager?: EntityManager): Promise<void> {
    await this.attempts(manager).update({ id }, { ...patch, updatedAt: new Date() });
  }

  /** Every attempt of one kind, newest first — the retry window and the summary. */
  async history(
    userId: string,
    kind: PersonVerificationKind,
    manager?: EntityManager,
  ): Promise<PersonVerificationRow[]> {
    return this.attempts(manager).find({
      where: { userId, kind },
      order: { createdAt: 'DESC', id: 'DESC' },
    });
  }

  async forUser(userId: string): Promise<PersonVerificationRow[]> {
    return this.attempts().find({ where: { userId }, order: { createdAt: 'DESC', id: 'DESC' } });
  }

  /** The review console's page: oldest first, as a queue is worked. */
  async queue(filter: {
    readonly statuses: readonly PersonVerificationStatus[];
    readonly kind?: PersonVerificationKind | undefined;
    /** `true`: only attempts whose age signal fired (P74's under-age escalations). */
    readonly underage?: boolean | undefined;
    readonly limit: number;
    readonly offset: number;
  }): Promise<{ items: PersonVerificationRow[]; total: number }> {
    const [items, total] = await this.attempts().findAndCount({
      where: {
        status: In([...filter.statuses]),
        ...(filter.kind === undefined ? {} : { kind: filter.kind }),
        ...(filter.underage === undefined ? {} : { underageSuspected: filter.underage }),
      },
      order: { createdAt: 'ASC', id: 'ASC' },
      take: filter.limit,
      skip: filter.offset,
    });
    return { items, total };
  }

  /** How many attempts are open right now, per status — the console's header. */
  async openCounts(): Promise<Record<string, number>> {
    const rows: { status: string; count: string }[] = await this.attempts()
      .createQueryBuilder('attempt')
      .select('attempt.status', 'status')
      .addSelect('count(*)', 'count')
      .where('attempt.status IN (:...open)', { open: [...OPEN_VERIFICATION_STATUSES] })
      .groupBy('attempt.status')
      .getRawMany();
    return Object.fromEntries(rows.map((row) => [row.status, Number(row.count)]));
  }

  /* ------------------------------------------------------ spoof findings */

  /**
   * Record today's finding. `null` when today's already exists — the UNIQUE
   * row is what makes a device reporting every minute one case a day.
   */
  async insertFinding(input: NewSpoofFinding): Promise<string | null> {
    const rows: { id: string }[] = await this.dataSource.query(
      `INSERT INTO location_spoof_findings
         (user_id, finding_day, signals, score, speed_kmh, ip_distance_km)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (user_id, finding_day) DO NOTHING
       RETURNING id`,
      [
        input.userId,
        input.findingDay,
        [...input.signals],
        input.score,
        input.speedKmh === null || !Number.isFinite(input.speedKmh) ? null : input.speedKmh,
        input.ipDistanceKm,
      ],
    );
    return rows[0]?.id ?? null;
  }

  async attachFindingCase(findingId: string, caseId: string): Promise<void> {
    await this.dataSource
      .getRepository(LocationSpoofFindingRow)
      .update({ id: findingId }, { caseId });
  }

  /**
   * How many spoof findings this account has since a day (P85b).
   *
   * The Deception Detector's `location_flagged` signal. A count rather than the
   * rows, because the score needs "has this happened" and a scoring job has no
   * business holding somebody's coordinates — which the row does not carry
   * either (P70 stores signals and two distances, never a point).
   */
  async countFindingsSince(userId: string, sinceDay: string): Promise<number> {
    return this.dataSource
      .getRepository(LocationSpoofFindingRow)
      .createQueryBuilder('f')
      .where('f.user_id = :userId AND f.finding_day >= :sinceDay', { userId, sinceDay })
      .getCount();
  }

  /**
   * Accounts with a spoof finding since a day (P85b).
   *
   * The third of the nightly deception scan's candidate sources. A spoof
   * finding is the platform noticing something on its own, with nobody
   * complaining, and it is a `location_flagged` signal — so an account that has
   * one must be reachable by the scan that weighs it.
   */
  async usersWithFindingsSince(sinceDay: string, limit: number): Promise<string[]> {
    const rows: { user_id: string }[] = await this.dataSource.query(
      `SELECT DISTINCT f.user_id
         FROM location_spoof_findings f
        WHERE f.finding_day >= $1
        LIMIT $2`,
      [sinceDay, limit],
    );
    return rows.map((row) => row.user_id);
  }

  async findingsFor(userId: string): Promise<LocationSpoofFindingRow[]> {
    return this.dataSource
      .getRepository(LocationSpoofFindingRow)
      .find({ where: { userId }, order: { findingDay: 'DESC' } });
  }

  /* ------------------------------------------------------------ erasure */

  async eraseFor(userId: string, manager?: EntityManager): Promise<number> {
    const entityManager = manager ?? this.dataSource.manager;
    const attempts = await entityManager.getRepository(PersonVerificationRow).delete({ userId });
    const findings = await entityManager.getRepository(LocationSpoofFindingRow).delete({ userId });
    return (attempts.affected ?? 0) + (findings.affected ?? 0);
  }

  private attempts(manager?: EntityManager): Repository<PersonVerificationRow> {
    return (manager ?? this.dataSource.manager).getRepository(PersonVerificationRow);
  }
}
