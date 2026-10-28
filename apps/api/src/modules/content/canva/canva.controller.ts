/**
 * Design with Canva (TASK-177 · `EVT-18`; PRD §12 q1269, q1286).
 *
 * | Route | Who |
 * |---|---|
 * | `GET /me/canva` | `@Requires('canva.design')`: available, connected |
 * | `POST /me/canva/connect`, `POST /me/canva/callback` | `@Requires('canva.design')`, the `auth` throttle |
 * | `DELETE /me/canva` | no `@Requires()` — removing your own connection is never gated (`self-service`) |
 * | `POST /events/:eventId/canva/design`, `…/import` | an editor of the event · `@Requires('canva.design')` |
 *
 * The callback is authenticated: the web's `/api/canva/callback` forwards the
 * `code` and `state` Canva redirected with, with the session that started the
 * flow, and `CanvaService` refuses a state that is anybody else's. `code` is a
 * body field the logger redacts.
 */

import {
  BadGatewayException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import type {
  CanvaCallbackResult,
  CanvaConnectStart,
  CanvaDesignOpen,
  CanvaStatus,
  MediaView,
} from '@jeiger/contracts';
import { IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength } from 'class-validator';

import { AuthThrottle } from '../../../security/throttle-buckets.js';
import { Requires } from '../../entitlement/can/requires.decorator.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { GalleryService } from '../media/gallery.service.js';
import { toHttp } from '../media/media.controller.js';
import { CanvaRejectedError, CanvaService } from './canva.service.js';

export class CanvaConnectDto {
  @ApiPropertyOptional({ format: 'uuid', description: 'The event to come back to.' })
  @IsOptional()
  @IsUUID('4')
  eventId?: string;
}

export class CanvaCallbackDto {
  @ApiProperty({ description: 'The authorization code Canva redirected with.' })
  @IsString()
  @MinLength(1)
  @MaxLength(2_048)
  code!: string;

  @ApiProperty({ description: 'The state minted by `connect`.' })
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{43}$/u)
  state!: string;
}

export class CanvaEventParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  eventId!: string;
}

async function translate<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (!(error instanceof CanvaRejectedError)) throw toHttp(error);
    const body = { message: error.message, reason: error.reason };
    switch (error.reason) {
      case 'unavailable':
        throw new ServiceUnavailableException(body);
      case 'forbidden':
        throw new ForbiddenException(body);
      case 'invalid_state':
      case 'refused':
        throw new UnprocessableEntityException(body);
      case 'not_connected':
      case 'reconnect':
      case 'no_design':
      case 'export_pending':
        throw new ConflictException(body);
      case 'export_failed':
      case 'upstream':
        throw new BadGatewayException(body);
    }
  }
}

@ApiTags('canva')
@ApiBearerAuth()
@Controller({ version: '1' })
export class CanvaController {
  constructor(
    private readonly canva: CanvaService,
    private readonly gallery: GalleryService,
  ) {}

  @Get('me/canva')
  @Requires('canva.design')
  @ApiOperation({ summary: 'Design with Canva: available, and connected? (EVT-18)' })
  @ApiOkResponse({ description: 'Whether Canva can be used and whether you have connected it.' })
  async status(@CurrentUser() principal: Principal): Promise<CanvaStatus> {
    return this.canva.status(principal.id);
  }

  @Post('me/canva/connect')
  @AuthThrottle()
  @HttpCode(HttpStatus.OK)
  @Requires('canva.design')
  @ApiOperation({ summary: 'Begin connecting Canva (PKCE); open the returned URL.' })
  @ApiOkResponse({ description: 'Canva’s authorization URL, valid ten minutes.' })
  async connect(
    @CurrentUser() principal: Principal,
    @Body() body: CanvaConnectDto,
  ): Promise<CanvaConnectStart> {
    return translate(async () => this.canva.connect(principal, body.eventId ?? null));
  }

  @Post('me/canva/callback')
  @AuthThrottle()
  @HttpCode(HttpStatus.OK)
  @Requires('canva.design')
  @ApiOperation({ summary: 'Finish connecting: the code and state Canva redirected with.' })
  @ApiOkResponse({ description: 'The event the flow started from, if any.' })
  async callback(
    @CurrentUser() principal: Principal,
    @Body() body: CanvaCallbackDto,
  ): Promise<CanvaCallbackResult> {
    return translate(async () => this.canva.complete(principal, body.code, body.state));
  }

  @Delete('me/canva')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Disconnect Canva; the connection is revoked at Canva.' })
  @ApiNoContentResponse({ description: 'Disconnected, or never connected.' })
  async disconnect(@CurrentUser() principal: Principal): Promise<void> {
    await this.canva.disconnect(principal.id);
  }

  @Post('events/:eventId/canva/design')
  @HttpCode(HttpStatus.OK)
  @Requires('canva.design')
  @ApiOperation({ summary: 'Open this event’s 1080×1080 poster design in Canva.' })
  @ApiOkResponse({ description: 'Canva’s edit URL for the design.' })
  async design(
    @CurrentUser() principal: Principal,
    @Param() params: CanvaEventParamDto,
  ): Promise<CanvaDesignOpen> {
    return translate(async () => this.canva.openDesign(principal, params.eventId));
  }

  @Post('events/:eventId/canva/import')
  @Requires('canva.design')
  @ApiOperation({
    summary: 'Bring the Canva design back as a poster upload (the MED-* pipeline runs on it).',
  })
  @ApiCreatedResponse({ description: 'The poster media, possibly still in moderation.' })
  async import(
    @CurrentUser() principal: Principal,
    @Param() params: CanvaEventParamDto,
  ): Promise<MediaView> {
    return translate(async () =>
      this.gallery.view(await this.canva.importDesign(principal, params.eventId)),
    );
  }
}
