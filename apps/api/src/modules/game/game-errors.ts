/**
 * The game module's refusals, and the one place they become HTTP (P58).
 *
 * - **404** `not_found`, and **404** `not_a_player` — deliberately the same
 *   status. A game id is a uuid somebody can guess at, and "forbidden" would
 *   confirm one exists and that two named people are playing for a date. The
 *   pattern `costshare-errors.ts` sets for an event a caller may not see.
 * - **409** `not_in_progress`, `no_open_cycle`, `window_closed`,
 *   `already_committed`, `already_revealed`, `not_committed` — the game is not
 *   in a state this move leaves from, and a retry of the same body cannot fix
 *   it.
 * - **409** `forged_reveal` — its own reason rather than folded into the rest,
 *   because a client that hit it has a real bug (or is cheating) and the two
 *   deserve different words. It is already a `reveal_rejected` row in the
 *   immutable log by the time this is thrown.
 * - **503** `game_unavailable` — the final reveal could not bind its result
 *   because the cost-share catalogue is not seeded (TASK-156). An operator's
 *   problem, not the player's: the reveal rolls back and can be sent again,
 *   and the response is a refusal the client words, never a bare 500.
 */

import { ConflictException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { SchemeCatalogueMissingError } from '../costshare/binding/rps-binding.port.js';

import { GameRefusedError, type GameRefusalReason } from './game.service.js';

/** Which refusals are "not there, as far as you are concerned". */
const NOT_FOUND: ReadonlySet<GameRefusalReason> = new Set(['not_found', 'not_a_player']);

export function asHttp(error: GameRefusedError): Error {
  const body = { code: error.reason, message: error.message };
  return NOT_FOUND.has(error.reason)
    ? new NotFoundException('No such game.')
    : new ConflictException(body);
}

/** Run `work`, turning this module's refusals into responses. */
export async function translateGameError<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof GameRefusedError) throw asHttp(error);
    if (error instanceof SchemeCatalogueMissingError) {
      throw new ServiceUnavailableException({
        code: 'game_unavailable',
        message: 'The game cannot settle its result right now. Try again in a few minutes.',
      });
    }
    throw error;
  }
}
