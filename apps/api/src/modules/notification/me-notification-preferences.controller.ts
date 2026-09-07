/**
 * `/api/v1/me/notification-preferences` — feature map §32's "per-category
 * email/push/SMS/inbox toggles, marketing opt-in".
 *
 * `GET` always returns **all six** families with defaults filled in, whether or
 * not the user has ever saved anything. The screen renders a complete grid, and
 * making the client merge defaults would put the defaults in three clients that
 * would then disagree the day one of them changes.
 *
 * `PUT` takes one family. Deliberately not the whole grid: a full-document PUT
 * from a stale screen silently reverts a change made on another device, and the
 * screen only ever changes one row at a time anyway.
 *
 * **A preference cannot switch off a transactional message.** The seven Account
 * templates ignore the toggle — see `preferences.service.ts` — so the response
 * says so rather than letting the screen imply that turning off "account" email
 * would stop a verification link and break the account.
 *
 * **No `@Requires()`**, for the reason `me-notifications.controller.ts` gives:
 * there is no feature key for reading your own settings, and the `can()`
 * decorator is P14's.
 */

import { Body, Controller, Get, Put, Req } from '@nestjs/common';
import type { NotificationPreference } from '@jeiger/contracts';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';

import { currentUserId, type RequestWithUser } from './current-user.js';
import {
  NotificationPreferenceDto,
  NotificationPreferencesResponse,
} from './dto/notifications.dto.js';
import { PreferencesService } from './preferences.service.js';

@ApiTags('me/notification-preferences')
@ApiBearerAuth()
@Controller({ path: 'me/notification-preferences', version: '1' })
export class MeNotificationPreferencesController {
  constructor(private readonly preferences: PreferencesService) {}

  @Get()
  @ApiOperation({
    summary: 'The caller’s notification preferences, one entry per trigger family.',
    description:
      'Every family is returned, with the shipped defaults (all channels on, marketing off) for ' +
      'anything the user has never saved. Transactional messages — verification, OTP, security ' +
      'alerts, billing — are sent regardless of these toggles.',
  })
  @ApiOkResponse({ type: NotificationPreferencesResponse })
  async list(@Req() request: RequestWithUser): Promise<NotificationPreferencesResponse> {
    const preferences = await this.preferences.forUser(currentUserId(request));
    // Copied out of the readonly contract type into the response class the
    // serializer and Swagger are built from.
    return { preferences: preferences.map(toDto) };
  }

  @Put()
  @ApiOperation({
    summary: 'Set one family’s toggles.',
    description:
      'One family per call rather than the whole grid: a full-document write from a stale screen ' +
      'would silently revert a change made on another device.',
  })
  @ApiOkResponse({ type: NotificationPreferencesResponse })
  async set(
    @Req() request: RequestWithUser,
    @Body() body: NotificationPreferenceDto,
  ): Promise<NotificationPreferencesResponse> {
    const userId = currentUserId(request);
    await this.preferences.set(userId, { ...body });
    return this.list(request);
  }
}

/** One contract preference as the response DTO. */
function toDto(preference: NotificationPreference): NotificationPreferenceDto {
  return {
    category: preference.category,
    email: preference.email,
    sms: preference.sms,
    push: preference.push,
    inbox: preference.inbox,
    marketingOptIn: preference.marketingOptIn,
  };
}
