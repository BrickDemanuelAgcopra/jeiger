/**
 * Where a competitive friendly game's confirmed result goes to move ratings —
 * TASK-262b (`EVT-24`, PRD §12 q1486, owner 2026-12-04: "Competitive only").
 *
 * The tournament module owns ratings and registers its recorder here on start
 * (the `EventGuestListRegistry` arrangement — the event module may not import
 * it). With nothing registered a result is only recorded. Called after the
 * confirmation is stored; a recorder that throws is logged, never the
 * confirmation's failure — the tournament module's own sweep is the backstop.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { GameResult } from '@jeiger/contracts';

export interface GameResultRatingsRecorder {
  recordConfirmed(input: {
    readonly eventId: string;
    /** The game's sport (`GAME_SPORTS`). */
    readonly sport: string;
    readonly result: GameResult;
  }): Promise<void>;
}

@Injectable()
export class GameResultRatingsRegistry {
  private readonly logger = new Logger(GameResultRatingsRegistry.name);
  private recorder: GameResultRatingsRecorder | undefined;

  register(recorder: GameResultRatingsRecorder): void {
    if (this.recorder !== undefined)
      this.logger.warn('the game result recorder was registered twice; keeping the later one');
    this.recorder = recorder;
  }

  async recordConfirmed(
    input: Parameters<GameResultRatingsRecorder['recordConfirmed']>[0],
  ): Promise<void> {
    if (this.recorder === undefined) return;
    try {
      await this.recorder.recordConfirmed(input);
    } catch (error) {
      this.logger.warn(
        `the rating for result ${input.result.id} was not recorded: ` +
          (error instanceof Error ? error.message : String(error)),
      );
    }
  }
}
