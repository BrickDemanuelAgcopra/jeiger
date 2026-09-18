/**
 * Request and response shapes for `/me/mode/dating` (`AUTH-5`).
 *
 * Same arrangement as the identity DTOs: `class-validator` at the boundary,
 * response classes so `@nestjs/swagger` has something to generate from, and
 * bounds mirroring `DatingModeResponseSchema` in `@jeiger/contracts`.
 */

import { ApiProperty } from '@nestjs/swagger';
import { IsBoolean } from 'class-validator';

export class DatingModeUpdateDto {
  @ApiProperty({ description: 'Turning it on needs a verified phone number (AUTH-2).' })
  @IsBoolean()
  enabled!: boolean;
}

export class DatingModeOffEffectsDto {
  @ApiProperty({ description: 'Excluded from dating candidate generation while off.' })
  hiddenFromCandidates!: boolean;
  @ApiProperty({ description: 'First-move and expiry timers stop counting while off.' })
  pauseMatchTimers!: boolean;
  @ApiProperty({ description: 'Existing conversations stay visible; nothing is deleted.' })
  chatsReadable!: boolean;
  @ApiProperty({ description: 'Whether a message can still be sent into them.' })
  chatsWritable!: boolean;
}

export class DatingModeDto {
  @ApiProperty() enabled!: boolean;
  @ApiProperty({
    description:
      'False until the account has a verified phone number and, where the region requires one, a photo verification.',
  })
  canEnable!: boolean;
  @ApiProperty({
    enum: ['phone_unverified', 'selfie_unverified'],
    nullable: true,
    description: 'Why the toggle cannot move, or null when it can.',
  })
  blockedReason!: 'phone_unverified' | 'selfie_unverified' | null;
  @ApiProperty({ format: 'date-time', nullable: true, type: String })
  changedAt!: string | null;
  @ApiProperty({ type: () => DatingModeOffEffectsDto })
  offEffects!: DatingModeOffEffectsDto;
}
