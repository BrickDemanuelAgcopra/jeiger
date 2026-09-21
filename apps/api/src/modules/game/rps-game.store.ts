/**
 * The only code that reads or writes `rps_games` and `rps_cycles`.
 *
 * Two rules live here and nowhere else:
 *
 * **The seat mapping.** PDD §5.2's columns are positional (`p1_*`, `p2_*`) and
 * the domain is seat-named (`RpsSeat`). Every translation between the two
 * happens in this file, so a rule elsewhere never has to remember which is
 * which — `seatColumns()` is the single point of it.
 *
 * **The lock.** A cycle is a child row, and P47 established the order for
 * deciding one: lock the **parent** first (`lockGame`, `SELECT … FOR UPDATE`),
 * then read the child under it. Two deadline jobs, a player's reveal and the
 * outage sweep can all reach the same game at the same instant; serialising
 * them on the game row is what makes exactly one of them the decision and the
 * rest no-ops.
 */

import { Injectable } from '@nestjs/common';
import { DataSource, type EntityManager } from 'typeorm';
import type { RpsCycleResolution, RpsHandKind, RpsScore, RpsSeat } from '@jeiger/contracts';

import { RpsCycleRow, RpsGameRow } from './entities/rps-game.entity.js';

/** Which positional column pair a seat writes. PDD §5.2: p1 challenger, p2 challengee. */
export function seatColumns(seat: RpsSeat): {
  readonly commit: 'p1Commit' | 'p2Commit';
  readonly reveal: 'p1Reveal' | 'p2Reveal';
  readonly nonce: 'p1RevealNonce' | 'p2RevealNonce';
} {
  return seat === 'challenger'
    ? { commit: 'p1Commit', reveal: 'p1Reveal', nonce: 'p1RevealNonce' }
    : { commit: 'p2Commit', reveal: 'p2Reveal', nonce: 'p2RevealNonce' };
}

export interface NewRpsGame {
  readonly eventId: string;
  readonly challengerId: string;
  readonly challengeeId: string;
  readonly bestOf: number;
  readonly cycleMinutes: number;
}

export interface GamePatch {
  readonly state?: RpsGameRow['state'];
  readonly currentCycle?: number;
  readonly score?: RpsScore;
  readonly winnerId?: string | null;
  readonly forfeitedBy?: string | null;
  readonly roomId?: string | null;
  readonly fallbackReason?: RpsGameRow['fallbackReason'];
  readonly fallbackAt?: Date | null;
  readonly startedAt?: Date | null;
  readonly decidedAt?: Date | null;
}

@Injectable()
export class RpsGameStore {
  constructor(private readonly dataSource: DataSource) {}

  private games(manager?: EntityManager) {
    return (manager ?? this.dataSource.manager).getRepository(RpsGameRow);
  }

  private cycles(manager?: EntityManager) {
    return (manager ?? this.dataSource.manager).getRepository(RpsCycleRow);
  }

  transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(work);
  }

  async insertGame(game: NewRpsGame, manager?: EntityManager): Promise<RpsGameRow> {
    const repository = this.games(manager);
    return repository.save(repository.create({ ...game, state: 'Created' }));
  }

  findById(id: string, manager?: EntityManager): Promise<RpsGameRow | null> {
    return this.games(manager).findOne({ where: { id } });
  }

  findByEvent(eventId: string, manager?: EntityManager): Promise<RpsGameRow | null> {
    return this.games(manager).findOne({ where: { eventId } });
  }

  /**
   * The parent row, locked for the length of the transaction.
   *
   * `undefined` for a game that is not there, so a caller distinguishes "gone"
   * from "locked and read" without a second query.
   */
  async lockGame(id: string, manager: EntityManager): Promise<RpsGameRow | undefined> {
    const [row] = await manager
      .createQueryBuilder(RpsGameRow, 'game')
      .setLock('pessimistic_write')
      .where('game.id = :id', { id })
      .getMany();
    return row;
  }

  async updateGame(id: string, patch: GamePatch, manager: EntityManager): Promise<void> {
    if (Object.keys(patch).length === 0) return;
    await manager.getRepository(RpsGameRow).update({ id }, patch);
  }

  /** Every live game, for the outage sweep. Ordered so a run is deterministic. */
  liveGames(manager?: EntityManager): Promise<RpsGameRow[]> {
    return this.games(manager)
      .createQueryBuilder('game')
      .where("game.state IN ('Created', 'InProgress')")
      .orderBy('game.created_at', 'ASC')
      .getMany();
  }

  async insertCycle(
    cycle: {
      readonly gameId: string;
      readonly cycleNo: number;
      readonly opensAt: Date;
      readonly closesAt: Date;
    },
    manager: EntityManager,
  ): Promise<RpsCycleRow> {
    const repository = manager.getRepository(RpsCycleRow);
    return repository.save(repository.create(cycle));
  }

  cycle(gameId: string, cycleNo: number, manager?: EntityManager): Promise<RpsCycleRow | null> {
    return this.cycles(manager).findOne({ where: { gameId, cycleNo } });
  }

  cyclesOf(gameId: string, manager?: EntityManager): Promise<RpsCycleRow[]> {
    return this.cycles(manager).find({ where: { gameId }, order: { cycleNo: 'ASC' } });
  }

  /**
   * How many of this game's cycles ended `double_no_pick`.
   *
   * The replay budget, counted from the rows rather than held in a column — see
   * the migration's header for why there is no counter.
   */
  async doubleNoPickCount(gameId: string, manager?: EntityManager): Promise<number> {
    return this.cycles(manager)
      .createQueryBuilder('cycle')
      .where('cycle.game_id = :gameId', { gameId })
      .andWhere("cycle.result_json->>'reason' = 'double_no_pick'")
      .getCount();
  }

  /** Record one seat's sealed commit. */
  async saveCommit(
    input: {
      readonly gameId: string;
      readonly cycleNo: number;
      readonly seat: RpsSeat;
      readonly commit: string;
    },
    manager: EntityManager,
  ): Promise<void> {
    const { commit } = seatColumns(input.seat);
    await manager
      .getRepository(RpsCycleRow)
      .update({ gameId: input.gameId, cycleNo: input.cycleNo }, { [commit]: input.commit });
  }

  /** Record one seat's verified reveal — the pick and the nonce it was hashed with. */
  async saveReveal(
    input: {
      readonly gameId: string;
      readonly cycleNo: number;
      readonly seat: RpsSeat;
      readonly pick: RpsHandKind;
      readonly nonce: string;
    },
    manager: EntityManager,
  ): Promise<void> {
    const { reveal, nonce } = seatColumns(input.seat);
    await manager
      .getRepository(RpsCycleRow)
      .update(
        { gameId: input.gameId, cycleNo: input.cycleNo },
        { [reveal]: input.pick, [nonce]: input.nonce },
      );
  }

  async resolveCycleRow(
    input: {
      readonly gameId: string;
      readonly cycleNo: number;
      readonly resolution: RpsCycleResolution;
      readonly at: Date;
    },
    manager: EntityManager,
  ): Promise<void> {
    await manager
      .getRepository(RpsCycleRow)
      .update(
        { gameId: input.gameId, cycleNo: input.cycleNo },
        { result: input.resolution, resolvedAt: input.at },
      );
  }

  /**
   * Write the trash-talk line, **once** (P84c).
   *
   * One conditional `UPDATE`, and every clause in the `WHERE` is load-bearing.
   * `banter IS NULL` is what makes a redelivered job, a retry and two workers
   * reduce to "exactly one matched" — the P82a shape — and it is why the line
   * two players are already reading can never become a different line.
   * `resolved_at IS NOT NULL` keeps the prompt's grounding honest: the sentence
   * is about how the cycle ended.
   *
   * No lock is taken. The game row's lock exists to serialise *decisions*, and
   * this is not one: a conditional update over a column nothing else writes
   * needs no more than the row lock PostgreSQL takes for it, and reaching for
   * the game's would put a vendor-latency job in the queue behind every commit
   * and every forfeit (P60's rule).
   *
   * Answers whether it wrote, which is what the job logs and the test asserts.
   */
  async writeBanter(
    gameId: string,
    cycleNo: number,
    line: string,
    at: Date,
    manager?: EntityManager,
  ): Promise<boolean> {
    const result = await this.cycles(manager)
      .createQueryBuilder()
      .update(RpsCycleRow)
      .set({ banter: line, banterAt: at })
      .where('game_id = :gameId', { gameId })
      .andWhere('cycle_no = :cycleNo', { cycleNo })
      .andWhere('banter IS NULL')
      .andWhere('resolved_at IS NOT NULL')
      .execute();
    return (result.affected ?? 0) > 0;
  }

  /** What each seat revealed in this cycle, as the domain reads it. */
  static picksOf(cycle: RpsCycleRow): {
    readonly challenger: RpsHandKind | null;
    readonly challengee: RpsHandKind | null;
  } {
    return {
      challenger: (cycle.p1Reveal as RpsHandKind | null) ?? null,
      challengee: (cycle.p2Reveal as RpsHandKind | null) ?? null,
    };
  }

  /** Which seat this user holds on this game, or `undefined` if neither. */
  static seatOf(game: RpsGameRow, userId: string): RpsSeat | undefined {
    if (game.challengerId === userId) return 'challenger';
    if (game.challengeeId === userId) return 'challengee';
    return undefined;
  }

  /** The user id behind a seat. */
  static userOf(game: RpsGameRow, seat: RpsSeat): string {
    return seat === 'challenger' ? game.challengerId : game.challengeeId;
  }
}
