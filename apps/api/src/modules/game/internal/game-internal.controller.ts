/**
 * `/api/v1/internal/game/*` — the routes `apps/game` calls (P58, P59; PDD §9.2).
 *
 * | route | who |
 * |---|---|
 * | `POST /internal/game/heartbeat` | the Colyseus fleet, saying it is up |
 * | `POST /internal/game/rooms/:gameId/join` | the room, resolving a room JWT |
 * | `POST /internal/game/rooms/:gameId/start` | the room, opening the first cycle |
 * | `GET  /internal/game/rooms/:gameId/state` | the room, reading what it shows (P59) |
 *
 * Every one is `@Public()` **and** `@ServiceToken()`, and none carries a
 * `@Requires()`: there is no `Principal` to resolve a capability for, because
 * the caller is a server rather than a person, and the shared secret is what
 * makes it ours.
 * The `@Requires` sweep waives them under `service-token`, which asserts both
 * decorators are present — so a route that lost the guard would fail the sweep
 * rather than quietly open to the internet.
 *
 * ## The room decides nothing
 *
 * PDD §9.2: *"the room is a view over this state, not the source of truth"*.
 * These endpoints are deliberately thin — they resolve a token, open a window,
 * say the fleet is alive. Commits and reveals do **not** come through here:
 * they are the player's own authenticated calls on `/games/:gameId`, so a
 * compromised game server cannot pick on somebody's behalf. That is the single
 * most important line in this file.
 */

import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';
import type { RpsRoomCosmetics, RpsRoomView } from '@jeiger/contracts';
import { ApiExcludeController, ApiOperation } from '@nestjs/swagger';

import { Public } from '../../../common/decorators/public.decorator.js';
import { ServiceToken } from '../../../common/guards/service-token.guard.js';
import { ROOM_TOKENS, type RoomTokenPort } from '../../identity/tokens/room-token.port.js';
import { Inject, NotFoundException } from '@nestjs/common';
import { GameIdParamDto } from '../dto/game.dto.js';
import { GameService } from '../game.service.js';
import { GameHeartbeatService } from '../outage/game-heartbeat.service.js';
import { RpsGameStore } from '../rps-game.store.js';
import { VirtualGoodsService } from '../economy/virtual-goods.service.js';
import { RoomJoinDto, RoomJoinResponse } from './game-internal.dto.js';

/**
 * Excluded from the published OpenAPI document.
 *
 * `api.access`'s tiers describe what an integrator may call, and this is not
 * that: it is one deployable talking to another with a secret neither publishes.
 * Documenting it would advertise a door whose only key is in a sealed secret.
 */
@ApiExcludeController()
@Controller({ path: 'internal/game', version: '1' })
@Public()
@ServiceToken('game')
export class GameInternalController {
  constructor(
    private readonly games: GameService,
    private readonly heartbeat: GameHeartbeatService,
    @Inject(ROOM_TOKENS) private readonly roomTokens: RoomTokenPort,
    private readonly goods: VirtualGoodsService,
  ) {}

  /**
   * The fleet is alive (PDD §9.2's fallback trigger).
   *
   * 204 and nothing else: a heartbeat that returned state would tempt a caller
   * to depend on it, and the only thing this records is "at this instant, a
   * game server was running".
   */
  @Post('heartbeat')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'The Colyseus fleet reports that it is up.' })
  async beat(): Promise<void> {
    await this.heartbeat.beat();
  }

  /**
   * Who is this, and may they be in this room?
   *
   * The room receives a JWT from a client and asks the API to resolve it rather
   * than verifying it itself — so the audience check, the `typ` check and the
   * seat check are all in one place, and a room that is running an old build
   * cannot accept a token this API would refuse.
   */
  @Post('rooms/:gameId/join')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Resolve a room JWT to a seat.' })
  async join(
    @Param() params: GameIdParamDto,
    @Body() body: RoomJoinDto,
  ): Promise<RoomJoinResponse> {
    let claims: { readonly userId: string; readonly gameId: string };
    try {
      claims = await this.roomTokens.verify(body.token);
    } catch {
      throw new NotFoundException('No such game.');
    }
    // A token minted for another game does not open this room.
    if (claims.gameId !== params.gameId) throw new NotFoundException('No such game.');

    const game = await this.games.byId(params.gameId);
    const seat = game === null ? undefined : RpsGameStore.seatOf(game, claims.userId);
    if (game === null || seat === undefined) throw new NotFoundException('No such game.');

    return {
      userId: claims.userId,
      gameId: game.id,
      seat,
      state: game.state,
      bestOf: game.bestOf,
      currentCycle: game.currentCycle,
    };
  }

  /**
   * Open the first cycle, or report the one already open.
   *
   * Idempotent under the game's lock, so two players joining at once open one
   * window between them — and a room restarting does not open a second.
   */
  @Post('rooms/:gameId/start')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Open the first pick window.' })
  async start(@Param() params: GameIdParamDto): Promise<{ readonly currentCycle: number }> {
    const game = await this.games.start(params.gameId);
    if (game === undefined) throw new NotFoundException('No such game.');
    return { currentCycle: game.currentCycle };
  }

  /**
   * What the room shows (P59, ADR-067).
   *
   * The room holds no state of its own: it rebuilds from this after a restart,
   * re-reads it when a player says they have moved, and polls it when a
   * deadline passes. See `room-view.ts` for why it carries whether a seat
   * moved but never what it picked.
   */
  @Get('rooms/:gameId/state')
  @ApiOperation({ summary: 'The authoritative state the room is a view over.' })
  async state(@Param() params: GameIdParamDto): Promise<RpsRoomView> {
    const view = await this.games.roomView(params.gameId);
    if (view === undefined) throw new NotFoundException('No such game.');
    return view;
  }

  /**
   * P102a · `RPS-8`: what each seat has equipped and may send, read **when a
   * seat joins** rather than on every poll (PRD §12 q337, q1016). The defaults
   * for a player the `virtual_goods` flag is off for or the age gate refuses.
   */
  @Get('rooms/:gameId/cosmetics')
  @ApiOperation({ summary: 'Each seat’s equipped cosmetics and the emotes it may send.' })
  async cosmetics(@Param() params: GameIdParamDto): Promise<RpsRoomCosmetics> {
    const game = await this.games.byId(params.gameId);
    if (game === null) throw new NotFoundException('No such game.');
    const seats = await this.goods.cosmeticsOf([game.challengerId, game.challengeeId]);
    return {
      challenger: seats.get(game.challengerId)!,
      challengee: seats.get(game.challengeeId)!,
    };
  }
}
