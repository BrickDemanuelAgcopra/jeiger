/**
 * `RpsCheatScanService` — the row reader and the seam (`RPS-7`; P64). The
 * detectors are the contracts' and are tested there; what is under test here
 * is how a Cassandra row becomes a line, and what the scan does without a
 * Trust & Safety port. The end-to-end run is `game-jobs.test.ts`.
 */

import { describe, expect, it } from 'vitest';

import {
  RpsCheatScanService,
  toLogLine,
} from '../../../src/modules/game/cheat/rps-cheat-scan.service.js';
import type { RpsGameLogService } from '../../../src/modules/game/rps-game-log.service.js';
import type { RpsStandingsStore } from '../../../src/modules/game/standings/rps-standings.store.js';
import type { ConfigStore } from '../../../src/modules/config/config-store.service.js';
import {
  CHALLENGEE,
  FakeRpsGameLog,
  FakeRpsGameStore,
  fakeGameConfig,
  gameRow,
} from './support/game-fakes.js';
import { FakeStandingsStore } from './support/standings-fakes.js';

describe('toLogLine', () => {
  it('reads the columns the detectors need and coerces a driver uuid to a string', () => {
    const at = new Date('2026-09-17T09:45:00.000Z');
    expect(
      toLogLine({
        kind: 'reveal_rejected',
        cycle_no: 2,
        seat: 'challengee',
        actor_id: { toString: () => CHALLENGEE },
        logged_at: at,
        nonce: 'never read',
      }),
    ).toStrictEqual({
      kind: 'reveal_rejected',
      cycleNo: 2,
      seat: 'challengee',
      actorId: CHALLENGEE,
      loggedAt: at,
    });
  });

  it('nulls what it cannot read and drops a row with no kind', () => {
    expect(
      toLogLine({ kind: 'commit', seat: 'referee', cycle_no: '1', logged_at: 'yesterday' }),
    ).toStrictEqual({
      kind: 'commit',
      cycleNo: null,
      seat: null,
      actorId: null,
      loggedAt: null,
    });
    expect(toLogLine({ seq: 1 })).toBeNull();
  });
});

describe('without a Trust & Safety port', () => {
  it('still records the finding, unfiled', async () => {
    const games = new FakeRpsGameStore();
    const store = new FakeStandingsStore(games);
    const log = new FakeRpsGameLog();
    games.seed(gameRow({ state: 'Finished', decidedAt: new Date('2026-09-17T10:00:00.000Z') }));
    log.entries.push({
      kind: 'reveal_rejected',
      seq: 1,
      cycle_no: 1,
      seat: 'challengee',
      actor_id: CHALLENGEE,
      logged_at: new Date('2026-09-17T09:45:00.000Z'),
    });
    const config = fakeGameConfig({
      'rps.cheat_rules': { minCommitMs: 500, minFastCycles: 2 },
      'rps.cheat_report_reason': 'rps_cheating',
      'rps.stats_lookback_days': 2,
    });
    const scan = new RpsCheatScanService(
      store as unknown as RpsStandingsStore,
      log as unknown as RpsGameLogService,
      config as unknown as ConfigStore,
      undefined,
    );

    const summary = await scan.scan(new Date('2026-09-17T12:00:00.000Z'));
    expect(summary).toStrictEqual({ games: 1, findings: 1, filed: 0 });
    expect(store.cheats[0]).toMatchObject({
      userId: CHALLENGEE,
      kind: 'mismatched_reveal',
      caseId: null,
    });
  });

  it('reads nothing outside the lookback window', async () => {
    const games = new FakeRpsGameStore();
    const store = new FakeStandingsStore(games);
    const log = new FakeRpsGameLog();
    games.seed(gameRow({ state: 'Finished', decidedAt: new Date('2026-09-01T10:00:00.000Z') }));
    const config = fakeGameConfig({
      'rps.cheat_rules': { minCommitMs: 500, minFastCycles: 2 },
      'rps.cheat_report_reason': 'rps_cheating',
      'rps.stats_lookback_days': 2,
    });
    const scan = new RpsCheatScanService(
      store as unknown as RpsStandingsStore,
      log as unknown as RpsGameLogService,
      config as unknown as ConfigStore,
      undefined,
    );
    expect(await scan.scan(new Date('2026-09-17T12:00:00.000Z'))).toStrictEqual({
      games: 0,
      findings: 0,
      filed: 0,
    });
    expect(log.entriesFor).not.toHaveBeenCalled();
  });
});
