/* oxlint-disable no-await-in-loop -- games are scanned one at a time on purpose: each is
   one Cassandra read and one or two inserts, and a nightly job fanning them out would
   contend with the players' own requests for the same pool (the P60 lesson). */
/**
 * The cheat scan — `RPS-7`'s "cheat-report feed → T&S" (P64 · TASK-064;
 * feature map §13 "Cheat detection, game logs", §40 Games ▸ Cheat Reports;
 * ADR-072).
 *
 * Reads every game that ended inside `rps.stats_lookback_days`, asks
 * `detectCheats` (a pure function in `@jeiger/contracts`) what its log shows,
 * and for each finding writes one `rps_cheat_reports` row and opens a Trust &
 * Safety case through `TRUST_DETECTIONS`. Three rules:
 *
 * 1. **The log is read, never written.** `entriesFor` is the only method this
 *    file calls on the log, and the append-only sweep in
 *    `test/modules/game/rps-game-log.test.ts` walks this folder too.
 * 2. **A finding is recorded before it is filed, and once.** The row's
 *    `UNIQUE (game_id, user_id, kind)` makes the second scan of an overlapping
 *    window insert nothing, and only an inserted row is filed — so a case is
 *    never opened twice for one finding. Filing after the insert means a
 *    filing failure leaves a row with `case_id NULL` that the console shows
 *    as "not filed", which is a better failure than a finding that vanished.
 * 3. **The scan says what it saw.** The case's evidence is the detector's
 *    sentence and the game id; whether it is cheating is the moderator's
 *    call on the case (`TS-2`), and nothing here restricts, warns or bans.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { detectCheats, RpsSeatSchema, type RpsLogLine } from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import {
  TRUST_DETECTIONS,
  type TrustDetectionsPort,
} from '../../trust/detections/trust-detections.port.js';
import type { RpsGameRow } from '../entities/rps-game.entity.js';
import { RpsGameLogService } from '../rps-game-log.service.js';
import { RpsGameStore } from '../rps-game.store.js';
import { RpsStandingsStore } from '../standings/rps-standings.store.js';

export const CHEAT_SCAN_DETECTOR = 'rps.cheat_scan';

export interface CheatScanSummary {
  readonly games: number;
  readonly findings: number;
  readonly filed: number;
}

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : 'unknown error';

/** One Cassandra row as the detector reads it; anything malformed is skipped. */
export function toLogLine(row: Record<string, unknown>): RpsLogLine | null {
  const kind = row['kind'];
  if (typeof kind !== 'string') return null;
  const cycleNo = row['cycle_no'];
  const seat = RpsSeatSchema.safeParse(row['seat']);
  const actorId = row['actor_id'];
  const loggedAt = row['logged_at'];
  return {
    kind,
    cycleNo: typeof cycleNo === 'number' ? cycleNo : null,
    seat: seat.success ? seat.data : null,
    actorId: actorId === null || actorId === undefined ? null : String(actorId),
    loggedAt: loggedAt instanceof Date ? loggedAt : null,
  };
}

@Injectable()
export class RpsCheatScanService {
  private readonly logger = new Logger(RpsCheatScanService.name);

  constructor(
    private readonly standings: RpsStandingsStore,
    private readonly log: RpsGameLogService,
    private readonly config: ConfigStore,
    @Optional() @Inject(TRUST_DETECTIONS) private readonly trust?: TrustDetectionsPort,
  ) {}

  async scan(now = new Date()): Promise<CheatScanSummary> {
    const [lookbackDays, rules, reason] = await Promise.all([
      this.config.get('rps.stats_lookback_days'),
      this.config.get('rps.cheat_rules'),
      this.config.get('rps.cheat_report_reason'),
    ]);
    const since = new Date(now.getTime() - lookbackDays * 86_400_000);
    const games = await this.standings.gamesDecidedSince(since);

    let findings = 0;
    let filed = 0;
    for (const game of games) {
      const lines = (await this.log.entriesFor(game.id))
        .map(toLogLine)
        .filter((line): line is RpsLogLine => line !== null);

      for (const finding of detectCheats(lines, rules)) {
        const userId = finding.actorId ?? RpsGameStore.userOf(game, finding.seat);
        const inserted = await this.standings.recordCheat({
          gameId: game.id,
          userId,
          kind: finding.kind,
          detail: finding.detail,
          caseId: null,
          detectedAt: now,
        });
        if (inserted === null) continue;
        findings += 1;
        if (await this.file(game, userId, inserted.id, finding.kind, finding.detail, reason)) {
          filed += 1;
        }
      }
    }

    if (findings > 0) {
      this.logger.warn(
        `cheat scan over ${games.length} game(s): ${findings} finding(s), ${filed} filed to Trust & Safety`,
      );
    }
    return { games: games.length, findings, filed };
  }

  private async file(
    game: RpsGameRow,
    userId: string,
    reportId: string,
    kind: string,
    detail: string,
    reason: string,
  ): Promise<boolean> {
    if (this.trust === undefined) {
      this.logger.warn(`TRUST_DETECTIONS is not available; cheat report ${reportId} was not filed`);
      return false;
    }
    try {
      const { caseId } = await this.trust.open({
        entityType: 'user',
        entityId: userId,
        reason,
        detector: CHEAT_SCAN_DETECTOR,
        note: `${kind.replace('_', ' ')} in game ${game.id}: ${detail}`,
        evidence: [{ kind: 'text', refId: game.id, value: `rps_game_log for game ${game.id}` }],
      });
      await this.standings.attachCase(reportId, caseId);
      return true;
    } catch (error) {
      this.logger.error(`could not file cheat report ${reportId}: ${messageOf(error)}`);
      return false;
    }
  }
}
