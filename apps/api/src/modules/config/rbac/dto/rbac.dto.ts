/**
 * `/admin/roles` and `/admin/users/:userId/roles` request and response shapes.
 *
 * `class-validator` at the Nest boundary (CLAUDE.md, Validation), checking
 * against the shared catalogue in `@jeiger/contracts` rather than against a
 * second copy of the role list — a DTO that knew the names independently would
 * eventually accept a role the seeder never created.
 */

import {
  BUSINESS_MODULES,
  PermissionKeySchema,
  RoleKeySchema,
  type BusinessModule,
  type PermissionKey,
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

@ValidatorConstraint({ name: 'isRoleKey' })
export class IsRoleKeyConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    return RoleKeySchema.safeParse(value).success;
  }

  defaultMessage(args: ValidationArguments): string {
    return `${args.property} must be a catalogued role key`;
  }
}

export class UserIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  userId!: string;
}

/**
 * Both parameters of `/admin/users/:userId/roles/:assignmentId`.
 *
 * Both, and not just the one the handler uses: the global `ValidationPipe` runs
 * with `forbidNonWhitelisted`, so a DTO that declared only `assignmentId` would
 * reject every request for carrying a `userId` it had not been told about.
 */
export class UserRoleParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  userId!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  assignmentId!: string;
}

export class GrantRoleDto {
  @ApiProperty({ description: 'A catalogued role key.', example: 'trust_safety' })
  @IsString()
  @Validate(IsRoleKeyConstraint)
  role!: RoleKey;

  /**
   * Required for every scope but `internal`, and refused for that one.
   *
   * The pairing is checked in `RbacService.grant` rather than here, because it
   * depends on which role was named — a rule a decorator cannot express, and
   * the same reason `SetConfigValueDto.value` defers to the key's own schema.
   */
  @ApiPropertyOptional({
    format: 'uuid',
    description: 'The business, group or network. Omit for an internal role.',
  })
  @IsOptional()
  @IsUUID('4')
  scopeId?: string;

  @ApiPropertyOptional({ description: 'Feature map §38 “job title”. Business scope only.' })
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
    description: 'Feature map §38 “per-module access”. Empty means everything the role allows.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(BUSINESS_MODULES.length)
  @IsIn(BUSINESS_MODULES, { each: true })
  modules?: BusinessModule[];
}

/** One catalogued permission, as `/admin/roles` returns it. */
export class PermissionResponse {
  @ApiProperty({ example: 'permission.config.edit' }) key!: PermissionKey;
  @ApiProperty() label!: string;
  @ApiProperty() description!: string;
  @ApiProperty({ description: 'True when holding it lets the holder change something.' })
  mutating!: boolean;
  @ApiProperty({ type: [String] }) scopes!: string[];
  @ApiPropertyOptional({
    enum: BUSINESS_MODULES,
    description: 'Which dashboard section it is reached through; business permissions only.',
  })
  module?: BusinessModule;
}

/** One role and what it grants. */
export class RoleResponse {
  @ApiProperty({ example: 'trust_safety' }) key!: string;
  @ApiProperty({ enum: ['internal', 'business', 'group', 'network'] }) scope!: RoleScope;
  @ApiProperty() label!: string;
  @ApiProperty({ nullable: true }) description!: string | null;
  @ApiProperty({ type: [String] }) permissions!: PermissionKey[];
  @ApiProperty({
    description: 'True when this role exists in the database as well as the catalogue.',
  })
  seeded!: boolean;
}

/** The whole matrix, which is what an admin console renders in one screen. */
export class RoleCatalogueResponse {
  @ApiProperty({ type: [RoleResponse] }) roles!: RoleResponse[];
  @ApiProperty({ type: [PermissionResponse] }) permissions!: PermissionResponse[];
}

/** One `user_roles` row. */
export class RoleAssignmentResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) userId!: string;
  @ApiProperty() role!: string;
  @ApiProperty({ enum: ['internal', 'business', 'group', 'network'] }) scope!: RoleScope;
  @ApiProperty({ format: 'uuid', nullable: true, description: 'null means every scope.' })
  scopeId!: string | null;
  @ApiProperty({ nullable: true }) jobTitle!: string | null;
  @ApiProperty({ type: [String] }) locationIds!: string[];
  @ApiProperty({ type: [String] }) modules!: string[];
  @ApiProperty({ format: 'uuid', nullable: true }) grantedBy!: string | null;
  @ApiProperty({ format: 'date-time' }) grantedAt!: string;
}

/**
 * `GET /me/roles` — what the caller holds.
 *
 * Flat lists rather than the assignment rows `RoleAssignmentResponse` carries:
 * a console renders controls from permissions, and the scope each grant came
 * from is a question the API re-answers on every call rather than one a client
 * should act on.
 */
export class MyRolesResponse {
  @ApiProperty({
    format: 'uuid',
    description:
      "The caller's own id — not a privilege, and what lets a console filter the audit log by the person reading it.",
  })
  userId!: string;

  @ApiProperty({ type: [String], description: 'Role keys, de-duplicated across scopes.' })
  roles!: string[];

  @ApiProperty({ type: [String], description: 'Derived from the role catalogue, never stored.' })
  permissions!: string[];

  @ApiProperty({ description: 'True when any held role is one of the sixteen internal roles.' })
  internal!: boolean;

  @ApiProperty({
    format: 'uuid',
    nullable: true,
    description: 'The administrator acting as this account (AUTH-7); null for an ordinary session.',
  })
  impersonatedBy!: string | null;
}

/** Exported so the permission list can be typed without re-deriving it. */
export const PERMISSION_KEY_SCHEMA = PermissionKeySchema;
