/**
 * Request and response shapes for `/me/devices` (`NOT-1`, P34 · TASK-034).
 *
 * `class-validator` at the boundary and `@jeiger/contracts` as the source of
 * every bound, the arrangement `notifications.dto.ts` explains: the decorators
 * check the envelope, and the constants they check against
 * (`PUSH_PLATFORMS`, `DEVICE_TOKEN_MAX_LENGTH`) are the same ones the phone's
 * own `DeviceRegistrationSchema` enforces before it posts. A limit written
 * twice is a limit that disagrees with itself the day one side changes.
 *
 * The response class is deliberately thin, and the field it does **not** have
 * is the point: there is no `token`. See `RegisteredDeviceSchema`.
 */

import {
  DEVICE_DISABLED_REASONS,
  DEVICE_TOKEN_MAX_LENGTH,
  PUSH_PLATFORMS,
  type DeviceDisabledReason,
  type PushPlatform,
} from '@jeiger/contracts';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class RegisterDeviceDto {
  @ApiProperty({
    description:
      'The token the OS handed the app — an APNs device token or an FCM registration token. ' +
      'Bounded rather than format-checked: neither vendor documents a maximum length, and a ' +
      'regex asserting today’s shape would reject tomorrow’s valid token.',
    maxLength: DEVICE_TOKEN_MAX_LENGTH,
  })
  @IsString()
  @MinLength(1)
  @MaxLength(DEVICE_TOKEN_MAX_LENGTH)
  token!: string;

  @ApiProperty({
    enum: PUSH_PLATFORMS,
    description: 'No `web`: JEIGER has no Web Push transport, so such a row could never deliver.',
  })
  @IsIn(PUSH_PLATFORMS)
  platform!: PushPlatform;

  @ApiPropertyOptional({ description: 'What a settings screen calls this device.', maxLength: 120 })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  deviceName?: string;

  @ApiPropertyOptional({ description: 'The app build that registered.', maxLength: 40 })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(40)
  appVersion?: string;

  @ApiPropertyOptional({
    description: 'BCP-47. A push lands in the language of the phone rather than of the account.',
    maxLength: 35,
  })
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(35)
  locale?: string;
}

export class RegisteredDeviceResponse {
  @ApiProperty() id!: string;
  @ApiProperty({ enum: PUSH_PLATFORMS }) platform!: PushPlatform;
  @ApiProperty({ nullable: true, type: String }) deviceName!: string | null;
  @ApiProperty({ nullable: true, type: String }) appVersion!: string | null;
  @ApiProperty({ nullable: true, type: String }) locale!: string | null;

  @ApiProperty({
    description:
      'The leading twelve hex characters of SHA-256(token). Enough for the app to recognise the ' +
      'device it is running on; never the token itself.',
  })
  tokenFingerprint!: string;

  @ApiProperty() createdAt!: string;
  @ApiProperty() lastSeenAt!: string;

  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Set when the provider reported the token gone, or the owner removed the device.',
  })
  disabledAt!: string | null;

  @ApiProperty({ nullable: true, enum: DEVICE_DISABLED_REASONS })
  disabledReason!: DeviceDisabledReason | null;
}

export class RegisteredDevicesResponse {
  @ApiProperty({ type: [RegisteredDeviceResponse] })
  devices!: RegisteredDeviceResponse[];
}
