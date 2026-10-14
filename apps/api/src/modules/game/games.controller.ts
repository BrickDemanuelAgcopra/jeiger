/**
 * `/api/v1/games/:gameId` — what a **player** does (`RPS-3`, `RPS-6`; P58).
 *
 * | route | gate |
 * |---|---|
 * | `GET  /games/:gameId` | none beyond the session — 404 for anyone not in the game |
 * | `GET  /games/:gameId/room-token` | the same; mints the PDD §9.2 room JWT |
 * | `POST /games/:gameId/commit` | waived `universal` — see below |
 * | `POST /games/:gameId/reveal` | the same |
 *
 * ## Why commit and reveal carry no `@Requires()` feature key
 *
 * `rps.challenge` is the capability to *start* a challenge, and the entitlement
 * matrix decides which plans hold it. Gating a **pick** on it would refuse the
 * challengee — the person who was invited, who never chose the scheme, and who
 * may be on a plan that does not carry the key. They would be trapped in a game
 * they cannot play and an event that cannot confirm.
 *
 * The alternative, an `rps.play` key, is the thing TASK-057's q328 warns
 * against: a feature key every plan must grant is a row that exists only to be
 * true. So these are waived `universal` in the `@Requires` sweep — a capability
 * every account in a game holds — exactly as collections, reviews and direct
 * messages are. The authorisation that matters is the one this controller
 * actually performs: **are you one of the two people in this game?**
 *
 * ## A stranger gets 404, not 403
 *
 * A game id is a uuid somebody might guess at; answering "forbidden" would
 * confirm one exists and tell them a date is being played for. `not_a_player`
 * and `not_found` both leave as 404.
 */

import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  NotFoundException,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  matchWinner,
  type RpsHistoryPage,
  type RpsLeaderboard,
  type RpsPlayerStats,
  type RpsScore,
} from '@jeiger/contracts';

import { EnvService } from '../../env/env.service.js';
import { ConfigStore } from '../config/config-store.service.js';
import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import { ROOM_TOKENS, type RoomTokenPort } from '../identity/tokens/room-token.port.js';
import {
  CommitAcceptedResponse,
  CommitPickDto,
  GameIdParamDto,
  GameViewResponse,
  RevealAcceptedResponse,
  RevealPickDto,
  RoomTokenResponse,
} from './dto/game.dto.js';
import {
  HistoryQueryDto,
  LeaderboardQueryDto,
  RpsHistoryPageResponse,
  RpsLeaderboardResponse,
  RpsPlayerStatsResponse,
} from './dto/standings.dto.js';
import { GameThrottle } from '../../security/throttle-buckets.js';
import { GameService } from './game.service.js';
import { RpsStandingsService } from './standings/rps-standings.service.js';
import { translateGameError } from './game-errors.js';
import { RpsGameStore } from './rps-game.store.js';

@ApiTags('games')
@ApiBearerAuth()
// CLAUDE.md: stricter on `/games` — the bucket was defined and applied nowhere
// until the TASK-109a audit (ASVS 13.x); every route here is a player's.
@GameThrottle()
@Controller({ path: 'games', version: '1' })
export class GamesController {
  constructor(
    private readonly games: GameService,
    private readonly env: EnvService,
    private readonly config: ConfigStore,
    private readonly standings: RpsStandingsService,
    @Inject(ROOM_TOKENS) private readonly roomTokens: RoomTokenPort,
  ) {}

  /*
   * `RPS-7` (P64). Three literal routes, declared **before** `:gameId` — the
   * P54 rule, asserted by `test/modules/game/games.controller.test.ts`: with
   * `:gameId` first, `GET /games/history` would be a lookup of a game called
   * "history" and answer 404 forever.
   */

  @Get('history')
  @ApiOperation({ summary: 'This player’s finished games, newest first.' })
  @ApiOkResponse({ type: RpsHistoryPageResponse })
  history(
    @CurrentUser() principal: Principal,
    @Query() query: HistoryQueryDto,
  ): Promise<RpsHistoryPage> {
    return this.standings.historyFor(principal.id, {
      cursor: query.cursor,
      limit: query.limit ?? 20,
    });
  }

  @Get('me/stats')
  @ApiOperation({ summary: 'This player’s wins, losses, forfeits and streaks.' })
  @ApiOkResponse({ type: RpsPlayerStatsResponse })
  stats(@CurrentUser() principal: Principal): Promise<RpsPlayerStats> {
    return this.standings.statsFor(principal.id);
  }

  @Get('leaderboard')
  @ApiOperation({
    summary: 'A board as last built, with this player’s own rank.',
    description:
      'Weekly (ISO week, UTC) or all-time; the global board, or one country’s with `region`. ' +
      'A player who opted out (`privacy.hideFromLeaderboard`) is on no board and is told so.',
  })
  @ApiOkResponse({ type: RpsLeaderboardResponse })
  leaderboard(
    @CurrentUser() principal: Principal,
    @Query() query: LeaderboardQueryDto,
  ): Promise<RpsLeaderboard> {
    return this.standings.leaderboard(
      { period: query.period ?? 'weekly', region: query.region ?? null },
      principal.id,
    );
  }

  @Get(':gameId')
  @ApiOperation({ summary: 'The game, from this player’s side.' })
  @ApiOkResponse({ type: GameViewResponse })
  @ApiNotFoundResponse({ description: 'No such game, or the caller is not in it.' })
  async view(
    @CurrentUser() principal: Principal,
    @Param() params: GameIdParamDto,
  ): Promise<GameViewResponse> {
    const game = await this.games.byId(params.gameId);
    const seat = game === null ? undefined : RpsGameStore.seatOf(game, principal.id);
    if (game === null || seat === undefined) throw new NotFoundException('No such game.');

    const score = game.score as RpsScore;
    const winner = matchWinner(score, game.bestOf);
    const [cycle, renderMode, reminders, outageGraceMinutes] = await Promise.all([
      game.currentCycle === 0 ? undefined : this.games.cycleView(game, seat, game.currentCycle),
      // P62: the three rows a client renders by, read here so that no client
      // holds them as constants (PDD §21) and no other module reads `rps.*`.
      this.config.get('rps.render_mode', {}),
      this.config.get('rps.reminders', {}),
      this.config.get('rps.outage_grace_minutes', {}),
    ]);

    return {
      id: game.id,
      eventId: game.eventId,
      state: game.state,
      seat,
      bestOf: game.bestOf,
      myScore: seat === 'challenger' ? score.challenger : score.challengee,
      opponentScore: seat === 'challenger' ? score.challengee : score.challenger,
      ...(cycle === undefined ? {} : { currentCycle: cycle }),
      ...(winner === null
        ? {}
        : { outcome: winner === seat ? ('win' as const) : ('loss' as const) }),
      rules: { renderMode, reminders, outageGraceMinutes },
    };
  }

  /**
   * PDD §9.2's room JWT: `userId`, `gameId`, short TTL.
   *
   * A `GET` because it creates nothing — it hands the caller a credential for
   * something they can already reach. Minting is `ROOM_TOKENS`', the identity
   * port, because the signing key is identity's and no module injects an
   * identity service.
   */
  @Get(':gameId/room-token')
  @ApiOperation({ summary: 'A short-lived JWT for the Colyseus room.' })
  @ApiOkResponse({ type: RoomTokenResponse })
  @ApiNotFoundResponse({ description: 'No such game, or the caller is not in it.' })
  async roomToken(
    @CurrentUser() principal: Principal,
    @Param() params: GameIdParamDto,
  ): Promise<RoomTokenResponse> {
    const game = await this.games.byId(params.gameId);
    if (game === null || RpsGameStore.seatOf(game, principal.id) === undefined) {
      throw new NotFoundException('No such game.');
    }

    const minted = await this.roomTokens.mint({ userId: principal.id, gameId: game.id });
    return {
      token: minted.token,
      expiresAt: minted.expiresAt.toISOString(),
      url: this.env.get('COLYSEUS_URL'),
    };
  }

  @Post(':gameId/commit')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Seal a pick (RPS-6).',
    description:
      'The hash only. The pick stays on the client until both commits are in, which is what ' +
      'stops an opponent answering a pick they can read.',
  })
  @ApiOkResponse({ type: CommitAcceptedResponse })
  @ApiBadRequestResponse({ description: 'Not a sha256 digest.' })
  @ApiConflictResponse({ description: 'Already committed, or the window has closed.' })
  @ApiNotFoundResponse({ description: 'No such game, or the caller is not in it.' })
  async commit(
    @CurrentUser() principal: Principal,
    @Param() params: GameIdParamDto,
    @Body() body: CommitPickDto,
  ): Promise<CommitAcceptedResponse> {
    return translateGameError(async () =>
      this.games.commit({ gameId: params.gameId, userId: principal.id, commit: body.commit }),
    );
  }

  @Post(':gameId/reveal')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Reveal a pick and prove it was the one committed (RPS-6).',
    description:
      'A reveal that does not hash to the commit is refused **and logged**: the rejected attempt ' +
      'is exactly what somebody reviewing a match wants to see.',
  })
  @ApiOkResponse({ type: RevealAcceptedResponse })
  @ApiConflictResponse({
    description: 'Forged reveal, already revealed, not committed, or the window has closed.',
  })
  @ApiNotFoundResponse({ description: 'No such game, or the caller is not in it.' })
  async reveal(
    @CurrentUser() principal: Principal,
    @Param() params: GameIdParamDto,
    @Body() body: RevealPickDto,
  ): Promise<RevealAcceptedResponse> {
    return translateGameError(async () =>
      this.games.reveal({
        gameId: params.gameId,
        userId: principal.id,
        pick: body.pick,
        nonce: body.nonce,
      }),
    );
  }
}
