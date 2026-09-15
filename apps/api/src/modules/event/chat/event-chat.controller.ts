/**
 * `POST /api/v1/events/:eventId/chat` — join the event chat, opening it if
 * nobody has (`EVT-9`, `SOC-4`; P50 · TASK-050). Reading and writing happen at
 * `/conversations/:conversationId`, like every other thread.
 *
 * No `@Requires()`: waived as `universal`. Talking to the people you are going
 * to an event with is not something feature map §29 sells a tier of; the gate
 * is attendance, decided in `EventChats`.
 */

import { Controller, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';

import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { EventChatJoinResponse } from '../dto/event-content.dto.js';
import { EventParamDto } from '../dto/event.dto.js';
import { translateEventError } from '../event-errors.js';
import { EventChats } from './event-chat.service.js';

@ApiTags('events')
@ApiBearerAuth()
@Controller({ path: 'events/:eventId/chat', version: '1' })
export class EventChatController {
  constructor(private readonly chats: EventChats) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Join the event chat. For attendees and the people running the event.',
    description: 'Idempotent. Answers the conversation id to use with `/conversations/:id`.',
  })
  @ApiOkResponse({ type: EventChatJoinResponse })
  async join(
    @CurrentUser() principal: Principal,
    @Param() params: EventParamDto,
  ): Promise<EventChatJoinResponse> {
    return translateEventError(async () => this.chats.join(principal, params.eventId));
  }
}
