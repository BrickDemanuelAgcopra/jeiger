/**
 * `/api/v1/me/devices` — where a push notification goes (`NOT-1`, P34).
 *
 * Three routes: register this device, list the ones this account has, sign one
 * out. Nothing else belongs here — a device is not editable, because every
 * field on it is reported by the phone and a hand-edited `platform` would
 * simply route a push to the wrong vendor.
 *
 * **`POST` is idempotent by token and therefore carries no `Idempotency-Key`.**
 * `@RequiresIdempotencyKey()` exists for writes whose *second* application is a
 * second effect — a charge, an invitation. Registering is an upsert keyed on the
 * token's hash, so ten identical posts leave one row; demanding a header would
 * make the app generate a key for a call it deliberately repeats on every cold
 * start.
 *
 * **It re-registers on every cold start, and that is the design.** The OS can
 * rotate a token while the app is closed, and a registration that happened once
 * at install would go stale silently — a phone that stops receiving with nobody
 * finding out. The cost of the repeat is one indexed upsert that
 * `skipUpdateIfNoValuesChanged` mostly turns into nothing.
 *
 * **No `@Requires()`**, for the reason `me-notifications.controller.ts` gives:
 * `FEATURE_KEYS` has no entry for receiving your own notifications, and it
 * should not — a plan that could switch off a security alert is not a plan.
 * The authorization that matters is that both writes are scoped by the caller's
 * own id, so a uuid guessed from another account's device list does nothing.
 *
 * **The response never carries a token.** See `RegisteredDeviceSchema`: what
 * comes back is a twelve-character digest prefix, which is enough for the app
 * to find the row for the phone it is running on and useless to anyone who
 * intercepts it.
 */

import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';

import { currentUserId, type RequestWithUser } from '../current-user.js';
import { DeviceTokenService } from './device-token.service.js';
import {
  RegisterDeviceDto,
  RegisteredDeviceResponse,
  RegisteredDevicesResponse,
} from './dto/devices.dto.js';

@ApiTags('me/devices')
@ApiBearerAuth()
@Controller({ path: 'me/devices', version: '1' })
export class MeDevicesController {
  constructor(private readonly devices: DeviceTokenService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Register this device for push notifications.',
    description:
      'Idempotent by token: a repeat refreshes `lastSeenAt` and re-activates a row a provider had ' +
      'marked unregistered. A token already held by another account is moved to this one — a ' +
      'handset that changed owners must not deliver to the previous one.',
  })
  @ApiCreatedResponse({ type: RegisteredDeviceResponse })
  async register(
    @Req() request: RequestWithUser,
    @Body() body: RegisterDeviceDto,
  ): Promise<RegisteredDeviceResponse> {
    const device = await this.devices.register(currentUserId(request), {
      token: body.token,
      platform: body.platform,
      ...(body.deviceName === undefined ? {} : { deviceName: body.deviceName }),
      ...(body.appVersion === undefined ? {} : { appVersion: body.appVersion }),
      ...(body.locale === undefined ? {} : { locale: body.locale }),
    });
    return { ...device };
  }

  @Get()
  @ApiOperation({
    summary: 'The devices this account has registered, newest first.',
    description:
      'Includes devices a provider reported gone, with `disabledReason`, so a settings screen can ' +
      'say why a phone stopped receiving rather than showing a shorter list than the owner expects.',
  })
  @ApiOkResponse({ type: RegisteredDevicesResponse })
  async list(@Req() request: RequestWithUser): Promise<RegisteredDevicesResponse> {
    const devices = await this.devices.list(currentUserId(request));
    // `structuredClone` rather than a spread in the map: the contract type is
    // `readonly`, the response class is not, and oxlint's `no-map-spread`
    // objects to the obvious copy.
    return { devices: devices.map((device) => structuredClone(device)) };
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Stop sending push notifications to one device.',
    description:
      'The row is kept and marked `removed_by_user` rather than deleted, so the removal appears in ' +
      'an AUTH-6 export and a reinstall on the same handset re-activates it.',
  })
  @ApiNoContentResponse()
  @ApiNotFoundResponse({ description: 'No live device of the caller’s has that id.' })
  async remove(
    @Req() request: RequestWithUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<void> {
    const removed = await this.devices.remove(currentUserId(request), id);
    // 404 rather than 204-for-everything: a client that removed the wrong row
    // should find out, and the answer is identical for "not yours" and "does
    // not exist", which is what keeps it from being an existence oracle.
    if (!removed) throw new NotFoundException('No such device.');
  }
}
