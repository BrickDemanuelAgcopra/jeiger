/**
 * Request shapes for the Guest Manager's routes (P97a · `RST-2`): class-validator
 * for the global `ValidationPipe` and the OpenAPI document. Every body is parsed
 * again with its `@jeiger/contracts` schema in the service, which is where the
 * cross-field rules live (a table's fewest and most covers, tables or a floor
 * plan but not both). A seating's `party` is a discriminated union and is
 * structured only by `SeatingPartySchema`, the way a shift's `windows` is.
 */

import {
  FLOOR_PLAN_MAX_EXTENT,
  FLOOR_ROTATION_RULES,
  SEATING_TABLES_MAX,
  TABLE_ASSIGNMENT_SUBJECTS,
  TABLE_CLEAR_TARGETS,
  TABLE_COVERS_CEILING,
  TABLE_HOST_ACTIONS,
  TABLE_SHAPES,
  type FloorRotationRule,
  type TableAssignmentSubject,
  type TableClearTarget,
  type TableHostActionName,
  type TableShape,
} from '@jeiger/contracts';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsISO8601,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';

export class FloorPlanWriteDto {
  @ApiProperty({ maxLength: 60 })
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  name!: string;

  @ApiProperty({ minimum: 1, maximum: FLOOR_PLAN_MAX_EXTENT })
  @IsInt()
  @Min(1)
  @Max(FLOOR_PLAN_MAX_EXTENT)
  width!: number;

  @ApiProperty({ minimum: 1, maximum: FLOOR_PLAN_MAX_EXTENT })
  @IsInt()
  @Min(1)
  @Max(FLOOR_PLAN_MAX_EXTENT)
  height!: number;

  @ApiPropertyOptional({ minimum: 0, maximum: 1000, default: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1000)
  sortOrder?: number;
}

export class TableSectionWriteDto {
  @ApiProperty({ maxLength: 40 })
  @IsString()
  @MinLength(1)
  @MaxLength(40)
  name!: string;

  @ApiProperty({ example: '#2f6fed' })
  @Matches(/^#[0-9a-fA-F]{6}$/u)
  colour!: string;

  @ApiPropertyOptional({
    format: 'uuid',
    nullable: true,
    description: 'The server who works it; they must run this business’s front of house.',
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsUUID()
  staffUserId?: string | null;
}

export class RestaurantTableWriteDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  floorPlanId!: string;

  @ApiProperty({ maxLength: 40 })
  @IsString()
  @MinLength(1)
  @MaxLength(40)
  label!: string;

  @ApiPropertyOptional({ minimum: 1, maximum: TABLE_COVERS_CEILING, default: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(TABLE_COVERS_CEILING)
  minCovers?: number;

  @ApiProperty({ minimum: 1, maximum: TABLE_COVERS_CEILING })
  @IsInt()
  @Min(1)
  @Max(TABLE_COVERS_CEILING)
  maxCovers!: number;

  @ApiProperty({ enum: TABLE_SHAPES })
  @IsIn(TABLE_SHAPES)
  shape!: TableShape;

  @ApiProperty({ minimum: 0, maximum: FLOOR_PLAN_MAX_EXTENT })
  @IsInt()
  @Min(0)
  @Max(FLOOR_PLAN_MAX_EXTENT)
  x!: number;

  @ApiProperty({ minimum: 0, maximum: FLOOR_PLAN_MAX_EXTENT })
  @IsInt()
  @Min(0)
  @Max(FLOOR_PLAN_MAX_EXTENT)
  y!: number;

  @ApiProperty({ minimum: 1, maximum: FLOOR_PLAN_MAX_EXTENT })
  @IsInt()
  @Min(1)
  @Max(FLOOR_PLAN_MAX_EXTENT)
  width!: number;

  @ApiProperty({ minimum: 1, maximum: FLOOR_PLAN_MAX_EXTENT })
  @IsInt()
  @Min(1)
  @Max(FLOOR_PLAN_MAX_EXTENT)
  height!: number;

  @ApiPropertyOptional({ minimum: 0, maximum: 359, default: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(359)
  rotation?: number;

  @ApiPropertyOptional({
    format: 'uuid',
    nullable: true,
    description: 'The reservation seating area its covers count in; null counts toward the room.',
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsUUID()
  areaId?: string | null;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsUUID()
  sectionId?: string | null;
}

export class SeatRequestDto {
  @ApiProperty({ type: [String], format: 'uuid', minItems: 1, maxItems: SEATING_TABLES_MAX })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(SEATING_TABLES_MAX)
  @IsUUID('all', { each: true })
  tableIds!: string[];

  @ApiProperty({
    description:
      '`{ kind: "reservation", reservationId }`, `{ kind: "waitlist", partyId }` or ' +
      '`{ kind: "walk_in", partySize }`.',
  })
  @IsObject()
  party!: Record<string, unknown>;
}

export class ClearSeatingDto {
  @ApiPropertyOptional({ enum: TABLE_CLEAR_TARGETS, default: 'cleaning' })
  @IsOptional()
  @IsIn(TABLE_CLEAR_TARGETS)
  nextStatus?: TableClearTarget;
}

export class CourseUpdateDto {
  @ApiProperty({
    nullable: true,
    description: 'One of `guest_manager.course_statuses`, or null to clear it.',
  })
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(32)
  courseStatus!: string | null;
}

export class TableHostActionDto {
  @ApiProperty({ enum: TABLE_HOST_ACTIONS })
  @IsIn(TABLE_HOST_ACTIONS)
  action!: TableHostActionName;
}

export class TableAssignmentWriteDto {
  @ApiProperty({ enum: TABLE_ASSIGNMENT_SUBJECTS })
  @IsIn(TABLE_ASSIGNMENT_SUBJECTS)
  subjectType!: TableAssignmentSubject;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  subjectId!: string;

  @ApiPropertyOptional({ type: [String], format: 'uuid', maxItems: SEATING_TABLES_MAX })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(SEATING_TABLES_MAX)
  @IsUUID('all', { each: true })
  tableIds?: string[];

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Every active table of this floor plan — a room, for a venue booking.',
  })
  @IsOptional()
  @IsUUID()
  floorPlanId?: string;
}

export class TableAssignmentQueryDto {
  @ApiPropertyOptional({
    format: 'date-time',
    description: 'Commitments ending after this instant.',
  })
  @IsOptional()
  @IsISO8601({ strict: true })
  from?: string;

  @ApiPropertyOptional({
    format: 'date-time',
    description: 'Commitments starting before this instant.',
  })
  @IsOptional()
  @IsISO8601({ strict: true })
  to?: string;
}

/** TASK-331 · `PUT /businesses/:id/floor/rotation`. */
export class FloorRotationRuleDto {
  @ApiProperty({ enum: FLOOR_ROTATION_RULES })
  @IsIn(FLOOR_ROTATION_RULES)
  rule!: FloorRotationRule;
}

/** TASK-331 · `PUT /businesses/:id/floor/rotation/sections/:sectionId/duty`. */
export class FloorServerDutyDto {
  @ApiProperty({ description: 'False sends the server off; true brings them back.' })
  @IsBoolean()
  onDuty!: boolean;
}
