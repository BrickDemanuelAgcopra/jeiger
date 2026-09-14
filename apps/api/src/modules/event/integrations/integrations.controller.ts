/**
 * `/api/v1/me/integrations` — connecting Zoom and Google Calendar (`EVT-8`,
 * `EVT-9`; feature map §11 "Zoom integration", "Google Calendar").
 *
 * Every route acts on the caller's own connection and carries no `@Requires()`:
 * waived as `self-service` — an account attaching or removing its own external
 * account, as linking a social identity is. The callback is authenticated too:
 * the web page the provider redirected to posts `code` and `state` with the same
 * session that started the flow, and `IntegrationConnections` refuses a state
 * that belongs to anybody else. Start and callback take the `auth` throttle.
 */

import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';

import { AuthThrottle } from '../../../security/throttle-buckets.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import {
  IntegrationCallbackDto,
  IntegrationConnectionResponse,
  IntegrationParamDto,
  IntegrationStartResponse,
} from '../dto/event-calendar.dto.js';
import { translateEventError } from '../event-errors.js';
import { CalendarSyncJobs } from '../calendar/google/calendar-sync.jobs.js';
import { IntegrationConnections } from './integration-connections.service.js';

@ApiTags('integrations')
@ApiBearerAuth()
@Controller({ path: 'me/integrations', version: '1' })
export class IntegrationsController {
  constructor(
    private readonly connections: IntegrationConnections,
    private readonly syncJobs: CalendarSyncJobs,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Zoom and Google Calendar: available, and connected?' })
  @ApiOkResponse({ type: [IntegrationConnectionResponse] })
  async list(@CurrentUser() principal: Principal): Promise<IntegrationConnectionResponse[]> {
    return this.connections.list(principal.id);
  }

  @Post(':provider/start')
  @AuthThrottle()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Begin connecting a provider; open the returned URL.' })
  @ApiOkResponse({ type: IntegrationStartResponse })
  async start(
    @CurrentUser() principal: Principal,
    @Param() params: IntegrationParamDto,
  ): Promise<IntegrationStartResponse> {
    return translateEventError(async () => {
      const started = await this.connections.start(principal.id, params.provider);
      return {
        authorizationUrl: started.authorizationUrl,
        expiresAt: started.expiresAt.toISOString(),
      };
    });
  }

  @Post(':provider/callback')
  @AuthThrottle()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Finish connecting: the code and state the provider redirected with.' })
  @ApiOkResponse({ type: IntegrationConnectionResponse })
  async callback(
    @CurrentUser() principal: Principal,
    @Param() params: IntegrationParamDto,
    @Body() body: IntegrationCallbackDto,
  ): Promise<IntegrationConnectionResponse> {
    return translateEventError(async () => {
      const view = await this.connections.complete(
        principal.id,
        params.provider,
        body.code,
        body.state,
      );
      if (params.provider === 'google_calendar') {
        // A fresh connection fills the calendar now rather than at the next change.
        await this.syncJobs.enqueue([principal.id], `connected:${Date.now()}`);
      }
      return view;
    });
  }

  @Delete(':provider')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Disconnect a provider. Events already in Google Calendar stay there.' })
  @ApiNoContentResponse()
  async disconnect(
    @CurrentUser() principal: Principal,
    @Param() params: IntegrationParamDto,
  ): Promise<void> {
    await this.connections.disconnect(principal.id, params.provider);
  }
}
