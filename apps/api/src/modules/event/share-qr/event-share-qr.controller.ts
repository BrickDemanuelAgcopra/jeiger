/**
 * `GET /api/v1/events/:eventId/qr.svg` and `/qr.png` — the event's share QR
 * (TASK-174 · `EVT-13`; PRD §12 q1282). `@Public()`: a signed-out visitor
 * may download the QR of an event they may see, exactly as they may copy its
 * link; a signed-in viewer is asked about as themself. A 404 for anything
 * else, and while `event_share_qr` is off. Two literal routes rather than a
 * format parameter, so each declares its own content type.
 */

import {
  Controller,
  Get,
  Header,
  NotFoundException,
  Param,
  Req,
  StreamableFile,
} from '@nestjs/common';
import {
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiTags,
} from '@nestjs/swagger';

import { Public } from '../../../common/decorators/public.decorator.js';
import type { RequestWithPrincipal } from '../../identity/current-user.decorator.js';
import { EventParamDto } from '../dto/event.dto.js';
import { EventShareQrService, type ShareQrFormat } from './event-share-qr.service.js';

@ApiTags('events')
@Controller({ path: 'events/:eventId', version: '1' })
export class EventShareQrController {
  constructor(private readonly qr: EventShareQrService) {}

  @Get('qr.svg')
  @Public()
  @Header('Cache-Control', 'private, max-age=600')
  @ApiProduces('image/svg+xml')
  @ApiOperation({
    summary: 'The event’s share QR as SVG: its public link, never a token (EVT-13).',
  })
  @ApiOkResponse({ description: 'An `image/svg+xml`.' })
  @ApiNotFoundResponse({ description: 'No event this viewer may see, or the feature is off.' })
  async svg(
    @Req() request: RequestWithPrincipal,
    @Param() params: EventParamDto,
  ): Promise<StreamableFile> {
    return this.file(request, params.eventId, 'svg');
  }

  @Get('qr.png')
  @Public()
  @Header('Cache-Control', 'private, max-age=600')
  @ApiProduces('image/png')
  @ApiOperation({ summary: 'The event’s share QR as a 1024 px PNG (EVT-13).' })
  @ApiOkResponse({ description: 'An `image/png`.' })
  @ApiNotFoundResponse({ description: 'No event this viewer may see, or the feature is off.' })
  async png(
    @Req() request: RequestWithPrincipal,
    @Param() params: EventParamDto,
  ): Promise<StreamableFile> {
    return this.file(request, params.eventId, 'png');
  }

  private async file(
    request: RequestWithPrincipal,
    eventId: string,
    format: ShareQrFormat,
  ): Promise<StreamableFile> {
    const bytes = await this.qr.render(request.user?.id ?? null, eventId, format);
    if (bytes === undefined) throw new NotFoundException('There is no QR code for this event.');
    return new StreamableFile(bytes, {
      type: format === 'svg' ? 'image/svg+xml' : 'image/png',
      length: bytes.length,
      disposition: `attachment; filename="event-${eventId}.${format}"`,
    });
  }
}
