/**
 * `POST /me/location/fixes` — the phone reports its GPS fix (P70 · `GEO-3`,
 * `TS-3` location spoofing; feature map §4 "GPS … Permit", "spoof detection").
 *
 * **No `@Requires()`**: reporting where you are is not a capability any plan
 * sells, and the `@Requires` sweep waives it as `universal`. The answer is the
 * same receipt whatever the check found (`LocationFixService` sets out why),
 * and the global throttle bounds how often a device can ask.
 */

import { Body, Controller, HttpCode, HttpStatus, Post, Req } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { IsLatitude, IsLongitude, IsNumber, IsOptional, Max, Min } from 'class-validator';
import type { LocationFixReceipt } from '@jeiger/contracts';

import type { RequestHeaders } from '../../geo/ip/ip-geolocation.types.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { LocationFixService } from './location-fix.service.js';

export class ReportLocationFixDto {
  @ApiProperty({ minimum: -90, maximum: 90 })
  @IsLatitude()
  latitude!: number;

  @ApiProperty({ minimum: -180, maximum: 180 })
  @IsLongitude()
  longitude!: number;

  @ApiPropertyOptional({ description: 'The device’s own accuracy radius, in metres.' })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(100_000)
  accuracyM?: number;
}

export class LocationFixReceiptResponse {
  @ApiProperty({ enum: [true] }) accepted!: true;
}

@ApiTags('trust')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'Authentication is required.' })
@Controller({ path: 'me/location', version: '1' })
export class MeLocationController {
  constructor(private readonly fixes: LocationFixService) {}

  @Post('fixes')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Report the device’s GPS fix (GEO-3).',
    description:
      'Checked against the connection’s IP location and the previous fix for spoofing; a fix that ' +
      'looks spoofed opens a Trust & Safety case and changes nothing else. The previous fix is ' +
      'kept only where the country’s lawful basis for location history allows it.',
  })
  @ApiOkResponse({ type: LocationFixReceiptResponse })
  async report(
    @CurrentUser() principal: Principal,
    @Req() request: { headers: RequestHeaders },
    @Body() body: ReportLocationFixDto,
  ): Promise<LocationFixReceipt> {
    await this.fixes.report(
      principal.id,
      {
        latitude: body.latitude,
        longitude: body.longitude,
        ...(body.accuracyM === undefined ? {} : { accuracyM: body.accuracyM }),
      },
      request.headers,
    );
    return { accepted: true };
  }
}
