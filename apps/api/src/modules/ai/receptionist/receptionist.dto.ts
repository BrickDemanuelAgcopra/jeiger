/**
 * Request DTOs for the AI receptionist's dashboard routes (P99a · `AIP-1`).
 *
 * The global `ValidationPipe` (`whitelist`, `forbidNonWhitelisted`) holds the
 * shape at the boundary and feeds the OpenAPI document; the service parses the
 * **sent** fields again with the contracts' `.strict()` schemas, which carry
 * the rules a decorator cannot say (a language listed twice, a greeting in a
 * language the receptionist does not speak, after-hours with no number) and
 * are what `apps/business` validates with too (the P98a arrangement).
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsISO8601,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import {
  RECEPTIONIST_MAX_EXTRA_LANGUAGES,
  RECEPTIONIST_MAX_FAQ,
  RECEPTIONIST_MAX_LEAD_QUESTIONS,
  RECEPTIONIST_MODES,
  RECEPTIONIST_OUTCOMES,
} from '@jeiger/contracts';

const LOCALE = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/u;
const E164 = /^\+[1-9]\d{1,14}$/u;
const KEY = /^[a-z][a-z0-9_]{1,39}$/u;

export class ReceptionistGreetingDto {
  @ApiProperty({ example: 'en-US' })
  @IsString()
  @Matches(LOCALE)
  locale!: string;

  @ApiProperty({ maxLength: 400 })
  @IsString()
  @MinLength(1)
  @MaxLength(400)
  text!: string;
}

export class ReceptionistFaqEntryDto {
  @ApiProperty({ maxLength: 200 })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  question!: string;

  @ApiProperty({ maxLength: 800 })
  @IsString()
  @MinLength(1)
  @MaxLength(800)
  answer!: string;
}

export class ReceptionistSettingsDto {
  @ApiProperty()
  @IsBoolean()
  enabled!: boolean;

  @ApiProperty({ enum: RECEPTIONIST_MODES })
  @IsIn(RECEPTIONIST_MODES)
  mode!: string;

  @ApiProperty({ maxLength: 40 })
  @IsString()
  @MinLength(1)
  @MaxLength(40)
  agentName!: string;

  @ApiProperty({ description: 'A key of `receptionist.voices`.' })
  @IsString()
  @Matches(KEY)
  voice!: string;

  @ApiProperty({ example: 'en-US' })
  @IsString()
  @Matches(LOCALE)
  locale!: string;

  @ApiProperty({ type: [String], maxItems: RECEPTIONIST_MAX_EXTRA_LANGUAGES })
  @IsArray()
  @ArrayMaxSize(RECEPTIONIST_MAX_EXTRA_LANGUAGES)
  @IsString({ each: true })
  @Matches(LOCALE, { each: true })
  languages!: string[];

  @ApiProperty({ type: [ReceptionistGreetingDto] })
  @IsArray()
  @ArrayMaxSize(RECEPTIONIST_MAX_EXTRA_LANGUAGES + 1)
  @ValidateNested({ each: true })
  @Type(() => ReceptionistGreetingDto)
  greetings!: ReceptionistGreetingDto[];

  @ApiProperty({ type: [ReceptionistFaqEntryDto], maxItems: RECEPTIONIST_MAX_FAQ })
  @IsArray()
  @ArrayMaxSize(RECEPTIONIST_MAX_FAQ)
  @ValidateNested({ each: true })
  @Type(() => ReceptionistFaqEntryDto)
  faq!: ReceptionistFaqEntryDto[];

  @ApiProperty({ type: [String], maxItems: RECEPTIONIST_MAX_LEAD_QUESTIONS })
  @IsArray()
  @ArrayMaxSize(RECEPTIONIST_MAX_LEAD_QUESTIONS)
  @IsString({ each: true })
  @MaxLength(200, { each: true })
  leadQuestions!: string[];

  @ApiProperty({ nullable: true, example: '+14155550123' })
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @Matches(E164)
  transferNumber!: string | null;

  @ApiProperty()
  @IsBoolean()
  recording!: boolean;

  @ApiProperty({ nullable: true, description: 'An https page the receptionist may text a caller.' })
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(1000)
  appointmentUrl!: string | null;
}

export class ReceptionistNumberRequestDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 99_999, description: 'An area code to look in.' })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(99_999)
  areaCode?: number;
}

export class ReceptionistCallListQueryDto {
  @ApiPropertyOptional({ enum: RECEPTIONIST_OUTCOMES })
  @IsOptional()
  @IsIn(RECEPTIONIST_OUTCOMES)
  outcome?: string;

  @ApiPropertyOptional({ description: 'The `next` of the previous page.' })
  @IsOptional()
  @IsISO8601({ strict: true })
  before?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 25 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class ReceptionistAnalyticsQueryDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 90, default: 30 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(90)
  days?: number;
}

/** The DTO as a plain object with only the sent fields (P88a: zod refuses own `undefined`s). */
export function plain(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(plain);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .map(([key, entry]) => [key, plain(entry)]),
  );
}
