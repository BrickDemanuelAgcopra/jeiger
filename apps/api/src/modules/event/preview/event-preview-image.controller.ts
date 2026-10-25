/**
 * `GET /api/v1/events/:eventId/preview-image` — a shared link's picture
 * (TASK-170 · `EVT-13`; PRD §12 q1267). See `EventPreviewImageService`.
 *
 * `@Public()` and read-only, so no `@Requires()`: the flag is asked in the
 * service, and everything else is what a signed-out visitor may already see.
 * A 404 for anything else — a crawler reads that as "no image", and the web's
 * `/api/events/:id/preview-image` then draws the title card. Its own segment
 * under `/events/:eventId`, which no other controller declares.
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
import {
  buildEntitlementContext,
  type EntitlementRequest,
} from '../../entitlement/can/entitlement-context.js';
import { EventParamDto } from '../dto/event.dto.js';
import { EventPreviewImageService } from './event-preview-image.service.js';

@ApiTags('events')
@Controller({ path: 'events/:eventId/preview-image', version: '1' })
export class EventPreviewImageController {
  constructor(private readonly previews: EventPreviewImageService) {}

  @Get()
  @Public()
  @Header('Cache-Control', 'public, max-age=600')
  @ApiProduces('image/png')
  @ApiOperation({
    summary: 'The 1200×630 picture a shared event link unfurls with (EVT-13).',
    description:
      'The public cover blurred to fill the frame, the whole cover on top. A 404 while ' +
      '`event_link_previews` is off, and for an event a signed-out visitor may not see, a Date ' +
      'Event, or a cover that is not public, approved and unflagged.',
  })
  @ApiOkResponse({ description: 'An `image/png`.' })
  @ApiNotFoundResponse({ description: 'Nothing a stranger may be shown.' })
  async image(
    @Req() request: EntitlementRequest,
    @Param() params: EventParamDto,
  ): Promise<StreamableFile> {
    const png = await this.previews.render(
      params.eventId,
      buildEntitlementContext(request).country,
    );
    if (png === undefined) throw new NotFoundException('There is no preview for this event.');
    return new StreamableFile(png, { type: 'image/png', length: png.length });
  }
}
