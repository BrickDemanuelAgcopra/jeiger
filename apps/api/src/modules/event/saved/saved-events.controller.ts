/**
 * `PUT / DELETE /api/v1/events/:eventId/save` — save an event (`EVT-9`; feature
 * map §11 "Save event"). The list is `GET /me/events?list=saved`.
 *
 * No `@Requires()`: waived as `universal`. Saving is a bookmark every account has,
 * which feature map §29 sells no tier of — the argument collections make.
 */

import { Controller, Delete, HttpCode, HttpStatus, Param, Put } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';

import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { SavedEventResponse } from '../dto/event-calendar.dto.js';
import { EventParamDto } from '../dto/event.dto.js';
import { translateEventError } from '../event-errors.js';
import { SavedEvents } from './saved-events.service.js';

@ApiTags('events')
@ApiBearerAuth()
@Controller({ path: 'events/:eventId/save', version: '1' })
export class SavedEventsController {
  constructor(private readonly saved: SavedEvents) {}

  @Put()
  @ApiOperation({ summary: 'Save a published event you can see. Saving twice is one save.' })
  @ApiOkResponse({ type: SavedEventResponse })
  async save(
    @CurrentUser() principal: Principal,
    @Param() params: EventParamDto,
  ): Promise<SavedEventResponse> {
    return translateEventError(async () => {
      const result = await this.saved.save(principal.id, params.eventId);
      return { saved: result.saved, savedAt: result.savedAt.toISOString() };
    });
  }

  @Delete()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Remove a save. Removing one that is not there is not an error.' })
  @ApiNoContentResponse()
  async unsave(@CurrentUser() principal: Principal, @Param() params: EventParamDto): Promise<void> {
    await this.saved.unsave(principal.id, params.eventId);
  }
}
