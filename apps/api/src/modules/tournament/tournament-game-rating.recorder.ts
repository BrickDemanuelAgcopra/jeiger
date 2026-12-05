/**
 * The tournament module's answer to the event module's
 * `GameResultRatingsRegistry` — TASK-262b (`EVT-24`, `TRN-12`; PRD §12 q1486,
 * owner 2026-12-04: "Competitive only"). A competitive friendly game's
 * confirmed result is recorded in the JEIGER rating and rated with its period;
 * the event module only calls this for a competitive game.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';

import { GameResultRatingsRegistry } from '../event/results/game-result-ratings.port.js';
import { TournamentRatingService } from './tournament-rating.service.js';

@Injectable()
export class TournamentGameRatingRecorder implements OnModuleInit {
  constructor(
    private readonly registry: GameResultRatingsRegistry,
    private readonly ratings: TournamentRatingService,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      recordConfirmed: async (input) => {
        await this.ratings.recordGame(input);
      },
    });
  }
}
