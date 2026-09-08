/**
 * `/businesses/:businessId/team` request and response shapes (feature map §38).
 *
 * The role is validated against the shared catalogue, not against a list this
 * file keeps: a DTO that knew the eight business roles independently would
 * eventually accept one the seeder never created, and the ladder is §38's to
 * change.
 */

import {
  BUSINESS_MODULES,
  RoleKeySchema,
  type BusinessModule,
  type RoleKey,
  type RoleScope,
} from '@jeiger/contracts';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Validate,
  ValidatorConstraint,
  type ValidationArguments,
  type ValidatorConstraintInterface,
} from 'class-validator';

@ValidatorConstraint({ name: 'isTeamRoleKey' })
export class IsTeamRoleKeyConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    return RoleKeySchema.safeParse(value).success;
  }

  defaultMessage(args: ValidationArguments): string {
    return `${args.property} must be a catalogued role key`;
  }
}

export class BusinessTeamParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  businessId!: string;
}

/**
 * Both parameters of `/businesses/:businessId/team/:assignmentId`.
 *
 * Both, because the global `ValidationPipe` runs with `forbidNonWhitelisted`
 * and would reject a request carrying a parameter the DTO had not declared.
 */
export class BusinessTeamMemberParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  businessId!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  assignmentId!: string;
}

export class InviteTeamMemberDto {
  @ApiProperty({ format: 'uuid', description: 'The account being added to the team.' })
  @IsUUID('4')
  userId!: string;

  @ApiProperty({ description: 'A business role key.', example: 'business.manager' })
  @IsString()
  @Validate(IsTeamRoleKeyConstraint)
  role!: RoleKey;

  @ApiPropertyOptional({ description: 'Feature map §38 “job title”.', example: 'Head of Bookings' })
  @IsOptional()
  @IsString()
  @Length(1, 80)
  jobTitle?: string;

  @ApiPropertyOptional({
    type: [String],
    format: 'uuid',
    description: 'Feature map §38 “location access”. Empty means every location.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @IsUUID('4', { each: true })
  locationIds?: string[];

  @ApiPropertyOptional({
    type: [String],
    enum: BUSINESS_MODULES,
    description:
      'Feature map §38 “per-module access”. Empty means everything the role allows; a list ' +
      'narrows the role and can never widen it.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(BUSINESS_MODULES.length)
  @IsIn(BUSINESS_MODULES, { each: true })
  modules?: BusinessModule[];
}

export class BusinessTeamMemberResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) userId!: string;
  @ApiProperty({ example: 'business.manager' }) role!: string;
  @ApiProperty({ enum: ['internal', 'business', 'group', 'network'] }) scope!: RoleScope;
  @ApiProperty({ format: 'uuid', nullable: true }) scopeId!: string | null;
  @ApiProperty({ nullable: true }) jobTitle!: string | null;
  @ApiProperty({ type: [String] }) locationIds!: string[];
  @ApiProperty({ type: [String], enum: BUSINESS_MODULES }) modules!: string[];
  @ApiProperty({ format: 'uuid', nullable: true }) grantedBy!: string | null;
  @ApiProperty({ format: 'date-time' }) grantedAt!: string;
}
