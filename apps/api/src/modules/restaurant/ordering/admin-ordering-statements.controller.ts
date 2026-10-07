/**
 * `/api/v1/admin/ordering-statements` — recording an ordering provider's
 * statement and reading what it reconciled (TASK-106i · `MON-3`, `RST-3`;
 * feature map §39 commissions row "reconciliation"; PRD §12 q882; ADR-167).
 *
 * Permissions: the affiliate registry's (PRD §12 q1114). Reading is
 * `permission.plan.read`, the fee schedule's read; recording moves money
 * claims to `succeeded` or `failed`, so it is finance's
 * (`permission.finance.manage`), audited in its own transaction. No
 * `@Requires()`: an internal route.
 */

import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import {
  MAX_ORDERING_STATEMENT_LINES,
  ORDERING_STATEMENT_VERDICTS,
  type OrderingStatement,
  type OrderingStatementList,
  type OrderingStatementVerdict,
} from '@jeiger/contracts';

import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { plain } from '../menus/menu.dto.js';
import { answer } from '../restaurant.errors.js';
import { OrderingStatementsService } from './ordering-statements.service.js';

const READ = 'permission.plan.read' as const;
const WRITE = 'permission.finance.manage' as const;
const PROVIDER_KEY = /^[a-z][a-z0-9_]{1,39}$/u;
const DEFAULT_PAGE = 50;
const MAX_PAGE = 100;

export class OrderingStatementLineDto {
  @ApiProperty({ maxLength: 200 })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  providerOrderId!: string;

  @ApiProperty({ enum: ORDERING_STATEMENT_VERDICTS })
  @IsIn(ORDERING_STATEMENT_VERDICTS)
  verdict!: OrderingStatementVerdict;

  @ApiProperty({
    minimum: 0,
    description: 'The commission the provider says it owes (minor units).',
  })
  @IsInt()
  @Min(0)
  commissionMinor!: number;

  @ApiProperty({ example: 'USD' })
  @Matches(/^[A-Z]{3}$/u)
  currency!: string;

  @ApiPropertyOptional({ nullable: true, type: String, maxLength: 200 })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  note?: string | null;
}

export class RecordOrderingStatementDto {
  @ApiProperty({ example: 'courier' })
  @Matches(PROVIDER_KEY)
  provider!: string;

  @ApiProperty({ maxLength: 100, description: 'The provider’s own statement id.' })
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  reference!: string;

  @ApiProperty({ example: '2026-09-01' })
  @IsString()
  periodStart!: string;

  @ApiProperty({ example: '2026-09-30' })
  @IsString()
  periodEnd!: string;

  @ApiProperty({ type: [OrderingStatementLineDto], maxItems: MAX_ORDERING_STATEMENT_LINES })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_ORDERING_STATEMENT_LINES)
  @ValidateNested({ each: true })
  @Type(() => OrderingStatementLineDto)
  lines!: OrderingStatementLineDto[];
}

export class OrderingStatementListQueryDto {
  @ApiPropertyOptional({ example: 'courier' })
  @IsOptional()
  @Matches(PROVIDER_KEY)
  provider?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'The last id of the previous page.' })
  @IsOptional()
  @IsUUID()
  after?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: MAX_PAGE })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_PAGE)
  limit?: number;
}

export class OrderingStatementParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  statementId!: string;
}

@ApiTags('admin/ordering-statements')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/ordering-statements', version: '1' })
export class AdminOrderingStatementsController {
  constructor(private readonly statements: OrderingStatementsService) {}

  @Get()
  @RequiresPermission(READ)
  @ApiOperation({
    summary: 'Recorded ordering statements, newest first, with their outcome counts.',
  })
  @ApiOkResponse({ description: 'An `OrderingStatementList`.' })
  async list(@Query() query: OrderingStatementListQueryDto): Promise<OrderingStatementList> {
    return this.statements.list({
      provider: query.provider ?? null,
      after: query.after ?? null,
      limit: query.limit ?? DEFAULT_PAGE,
    });
  }

  @Post()
  @RequiresPermission(WRITE)
  @ApiOperation({
    summary:
      'Record a provider’s statement: each accepted claim at JEIGER’s figure settles, each disputed one fails — once.',
  })
  @ApiCreatedResponse({ description: 'The `OrderingStatement`, every line with its outcome.' })
  @ApiBadRequestResponse({ description: 'Not a statement (`reason: invalid`, `field`).' })
  @ApiNotFoundResponse({ description: 'No such ordering provider.' })
  @ApiConflictResponse({ description: '`no_ordering_partner` or `duplicate_statement`.' })
  async record(
    @CurrentUser() principal: Principal,
    @Body() body: RecordOrderingStatementDto,
  ): Promise<OrderingStatement> {
    return answer(() => this.statements.record(plain(body), principal.id));
  }

  @Get(':statementId')
  @RequiresPermission(READ)
  @ApiOperation({ summary: 'One statement, every line with what it did.' })
  @ApiOkResponse({ description: 'The `OrderingStatement`.' })
  @ApiNotFoundResponse({ description: 'No such statement.' })
  async one(@Param() params: OrderingStatementParamDto): Promise<OrderingStatement> {
    return answer(() => this.statements.get(params.statementId));
  }
}
