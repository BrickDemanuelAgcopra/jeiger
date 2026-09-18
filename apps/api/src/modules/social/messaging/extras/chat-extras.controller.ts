/**
 * `/chat-extras` — what a composer offers before a message is sent (`SOC-2`;
 * feature map §19 "Chat extras"; P71 · TASK-071).
 *
 * Two reads and no writes: sending an extra is `POST
 * /conversations/:id/messages` with an `extra`, so it passes every rule a
 * message passes. Its own path rather than `/conversations/gifs`, which would
 * sit beside `/conversations/:conversationId` and be one route-order mistake
 * from a 400 on a uuid parse.
 *
 * No `@Requires()`: both are reads, and §29 sells no tier of either. Each is
 * behind its flag (`chat_gifs`, `question_game`), answered 403 `flag` when off.
 */

import { Controller, Get, Query, Req } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { GifSearchResult } from '@jeiger/contracts';

import type { RequestWithPrincipal } from '../../../identity/current-user.decorator.js';
import {
  GifSearchQueryDto,
  GifSearchResponse,
  QuestionGameQueryDto,
  QuestionGameResponse,
} from '../../dto/messaging.dto.js';
import { resolveSocialContext } from '../../social-context.js';
import { chatExtraHttpError } from '../conversations.controller.js';
import { ChatExtraRejectedError, ChatExtrasService } from './chat-extras.service.js';

@ApiTags('conversations')
@ApiBearerAuth()
@Controller({ path: 'chat-extras', version: '1' })
export class ChatExtrasController {
  constructor(private readonly extras: ChatExtrasService) {}

  /** `GET /chat-extras/gifs?q=` — the provider's search, proxied. */
  @Get('gifs')
  @ApiOperation({
    summary: 'Search GIFs.',
    description:
      'Proxied through the server so the provider key stays server-side and the provider never sees the person. Rated at most `messaging.gif_rating` for the caller’s region. Send one with `extra: { type: "gif", gifId }`.',
  })
  @ApiOkResponse({ type: GifSearchResponse })
  @ApiForbiddenResponse({ description: '`chat_gifs` is off here.' })
  @ApiServiceUnavailableResponse({
    description: 'No provider is configured, or it did not answer.',
  })
  async gifs(
    @Req() request: RequestWithPrincipal,
    @Query() query: GifSearchQueryDto,
  ): Promise<GifSearchResult> {
    return run(() =>
      this.extras.searchGifs(query.q, { ...resolveSocialContext(request), locale: query.locale }),
    );
  }

  /** `GET /chat-extras/questions` — the Question Game catalogue. */
  @Get('questions')
  @ApiOperation({
    summary: 'The Question Game catalogue.',
    description:
      'The active `question_game` items in the requested locale (falling back to the platform default). Ask one with `extra: { type: "question", key }`, or your own with `{ type: "question", text }`.',
  })
  @ApiOkResponse({ type: QuestionGameResponse })
  @ApiForbiddenResponse({ description: '`question_game` is off here.' })
  async questions(
    @Req() request: RequestWithPrincipal,
    @Query() query: QuestionGameQueryDto,
  ): Promise<{ items: { key: string; text: string }[] }> {
    return run(async () => ({
      items: await this.extras.questions({
        ...resolveSocialContext(request),
        locale: query.locale,
      }),
    }));
  }
}

async function run<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof ChatExtraRejectedError) throw chatExtraHttpError(error);
    throw error;
  }
}
