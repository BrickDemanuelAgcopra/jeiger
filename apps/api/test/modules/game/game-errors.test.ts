/**
 * `translateGameError` (P58; TASK-156): the game module's refusals become
 * HTTP, and an unseeded cost-share catalogue on the final reveal is a 503 the
 * client can word — never the bare 500 it was.
 */

import {
  ConflictException,
  HttpStatus,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import { SchemeCatalogueMissingError } from '../../../src/modules/costshare/binding/rps-binding.port.js';
import { translateGameError } from '../../../src/modules/game/game-errors.js';
import { GameRefusedError } from '../../../src/modules/game/game.service.js';

async function caught(error: Error): Promise<unknown> {
  try {
    await translateGameError(async () => {
      throw error;
    });
  } catch (thrown) {
    return thrown;
  }
  throw new Error('translateGameError resolved');
}

describe('translateGameError', () => {
  it('answers a missing catalogue row with 503 game_unavailable', async () => {
    const thrown = await caught(new SchemeCatalogueMissingError('date', 'CUSTOM'));

    expect(thrown).toBeInstanceOf(ServiceUnavailableException);
    const http = thrown as ServiceUnavailableException;
    expect(http.getStatus()).toBe(HttpStatus.SERVICE_UNAVAILABLE);
    expect(http.getResponse()).toMatchObject({ code: 'game_unavailable' });
  });

  it('keeps the module’s own refusals: 404 for a game you may not see, 409 otherwise', async () => {
    expect(await caught(new GameRefusedError('not_a_player', 'no'))).toBeInstanceOf(
      NotFoundException,
    );
    expect(await caught(new GameRefusedError('window_closed', 'late'))).toBeInstanceOf(
      ConflictException,
    );
  });

  it('lets anything it does not know through unchanged', async () => {
    const unknown = new TypeError('boom');
    expect(await caught(unknown)).toBe(unknown);
  });
});

describe('SchemeCatalogueMissingError', () => {
  it('names the event type and the scheme for the operator', () => {
    const error = new SchemeCatalogueMissingError('date', 'FIFTY_FIFTY');
    expect(error.message).toBe('FIFTY_FIFTY is not in the date scheme catalogue');
    expect(error.schemeCode).toBe('FIFTY_FIFTY');
  });
});
