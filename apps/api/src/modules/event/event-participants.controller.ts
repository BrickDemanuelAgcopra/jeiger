/**
 * `/api/v1/events/:eventId/participants` — `EVT-6`'s list.
 *
 * **No `@Requires()`, and the waiver is `universal`.** Feature map §29 sells no
 * tier of "may put a guest on your own event" — the capability sold is making and
 * publishing the event — and the one ceiling that exists, `attendees.max`, is an
 * organizer-audience *limit* on RSVPs that P48 applies. Adding a participant is
 * still bounded three ways, none of them a plan: `EventAccess.loadEditable` (the
 * organizer or a group organizer), `event.max_participants` counted under a row
 * lock, and `event.participant_invites_per_day` failing closed.
 *
 * **The list is the organizer's alone.** It carries other people's email
 * addresses and phone numbers, opened from `CONTACT_VAULT` for this response and
 * never logged. Somebody who may only *see* the event gets a 404 here.
 *
 * The body is validated twice: the DTO bounds its size, and
 * `EventParticipantWriteSchema` checks the address and number and that the
 * person is reachable at all — the rule `apps/web` validates against too.
 */

import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { EventParticipantWriteSchema } from '@jeiger/contracts';

import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import { AddParticipantDto, EventParamDto, ParticipantParamDto } from './dto/event.dto.js';
import { ParticipantResponse, toParticipantResponse } from './dto/event-response.dto.js';
import { translateEventError } from './event-errors.js';
import { EventParticipantService } from './participants/event-participant.service.js';

@ApiTags('events')
@ApiBearerAuth()
@Controller({ path: 'events/:eventId/participants', version: '1' })
export class EventParticipantsController {
  constructor(private readonly participants: EventParticipantService) {}

  @Get()
  @ApiOperation({ summary: 'The participant list, for somebody running the event.' })
  @ApiOkResponse({ type: [ParticipantResponse] })
  async list(
    @CurrentUser() principal: Principal,
    @Param() params: EventParamDto,
  ): Promise<ParticipantResponse[]> {
    return translateEventError(async () =>
      (await this.participants.list(principal.id, params.eventId)).map(toParticipantResponse),
    );
  }

  @Post()
  @ApiOperation({
    summary: 'Add a participant — a member or a non-member (EVT-6).',
    description:
      'Capped by `event.max_participants` and by `event.participant_invites_per_day` per organizer ' +
      '(429 when exceeded). The same address, number or account twice on one event is a 409. ' +
      'Nothing is sent here: invitations go out at `POST /events/:eventId/participants/send`.',
  })
  @ApiCreatedResponse({ type: ParticipantResponse })
  async add(
    @CurrentUser() principal: Principal,
    @Param() params: EventParamDto,
    @Body() body: AddParticipantDto,
  ): Promise<ParticipantResponse> {
    const parsed = EventParticipantWriteSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'That participant is not well formed.',
        reason: 'invalid',
        fieldErrors: parsed.error.issues.map((issue) => ({
          field: issue.path.join('.'),
          message: issue.message,
        })),
      });
    }
    return translateEventError(async () =>
      toParticipantResponse(await this.participants.add(principal.id, params.eventId, parsed.data)),
    );
  }

  @Delete(':participantId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Take somebody off the list.' })
  @ApiNoContentResponse()
  async remove(
    @CurrentUser() principal: Principal,
    @Param() params: ParticipantParamDto,
  ): Promise<void> {
    await translateEventError(async () =>
      this.participants.remove(principal.id, params.eventId, params.participantId),
    );
  }
}
