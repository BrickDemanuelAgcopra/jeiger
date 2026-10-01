/**
 * `POST /api/v1/ads/conversions` — the Conversion API (P101d · `ADS-3`;
 * feature map §26 row 4; ADR-144).
 *
 * **`@Public()`, no `@Requires()`, waived `signed-callback`**: the caller is an
 * organization's server, not a person, and holds no JEIGER session —
 * `enterprise.ads` was asked when its key was created. It proves itself with the signature over the raw
 * body (`x-jeiger-signature`) by the key named in `x-jeiger-conversion-key`,
 * which is why the body is read raw — a parsed and re-serialised body is not
 * what was signed. A refusal says only which rule refused: `invalid_signature`
 * (401), `invalid_report` (400), `unknown_unit` or `outside_window` (422),
 * `attribution_unavailable` (404).
 */

import {
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Logger,
  Post,
  Req,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  AD_CONVERSION_KEY_HEADER,
  AD_CONVERSION_SIGNATURE_HEADER,
  type AdConversionReceipt,
} from '@jeiger/contracts';

import { Public } from '../../../common/decorators/public.decorator.js';
import { answer } from '../ads.errors.js';
import { OfflineConversionService } from './offline-conversion.service.js';

/** What `bootstrap.ts`'s `rawBody: true` puts on the request. */
interface RawBodyRequest {
  readonly rawBody?: Buffer;
}

@ApiTags('ads')
@Controller({ path: 'ads/conversions', version: '1' })
export class ConversionsController {
  private readonly logger = new Logger(ConversionsController.name);

  constructor(private readonly conversions: OfflineConversionService) {}

  @Post()
  @Public()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Report a conversion on a unit the organization’s ad served.',
    description:
      'Body `{ unitId, conversionId, occurredAt }` (`AdConversionReportSchema`), signed. Answers ' +
      '`attributed` the first time and `duplicate` for an id already reported or a unit already converted.',
  })
  @ApiOkResponse({ description: '`{ status }`.' })
  async report(
    @Req() request: RawBodyRequest,
    @Headers(AD_CONVERSION_KEY_HEADER) keyId: string | undefined,
    @Headers(AD_CONVERSION_SIGNATURE_HEADER) signature: string | undefined,
  ): Promise<AdConversionReceipt> {
    const raw = request.rawBody;
    if (raw === undefined) {
      this.logger.error(
        'No raw body on a conversion report; NestFactory.create must be given rawBody: true.',
      );
      throw new ServiceUnavailableException('This deployment cannot verify conversion reports.');
    }
    return answer(() => this.conversions.report(keyId, signature, raw));
  }
}
