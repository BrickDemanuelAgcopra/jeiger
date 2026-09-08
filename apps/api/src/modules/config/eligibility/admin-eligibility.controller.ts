/**
 * `/api/v1/admin/eligibility-rules` — `AUTH-7`'s "set country/age eligibility",
 * feature map §1's "Geo availability manager; age & eligibility rules engine".
 *
 * Full CRUD, unlike `/admin/config` and `/admin/roles`: a rule is not a value
 * against a catalogued key, it is a *decision an administrator makes* — "this
 * capability is not available in these markets", "not below this age here" —
 * and the set of them is not knowable in advance. So rows are created and
 * destroyed, and every one of the four operations is audited.
 *
 * **The body is validated twice, on purpose.** `EligibilityRuleBodyDto` checks
 * the envelope at the Nest boundary and `EligibilityRuleInputSchema` checks the
 * rule — the cross-field invariant that a floor may not exceed a ceiling, which
 * no decorator expresses and which the admin console has to apply identically
 * before it offers to save.
 */

import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
  Put,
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
import {
  EligibilityRuleInputSchema,
  fieldErrorsFromZod,
  type EligibilityRule,
  type EligibilityRuleInput,
} from '@jeiger/contracts';

import { ValidationFailedException } from '../../../common/exceptions/validation-failed.exception.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { AdminOnly, RequiresPermission } from '../rbac/roles.guard.js';
import {
  EligibilityRuleBodyDto,
  EligibilityRuleIdParamDto,
  EligibilityRuleResponse,
} from './dto/eligibility.dto.js';
import { EligibilityRuleNotFoundError, EligibilityService } from './eligibility.service.js';

@ApiTags('admin/eligibility')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/eligibility-rules', version: '1' })
export class AdminEligibilityController {
  constructor(private readonly eligibility: EligibilityService) {}

  @Get()
  @RequiresPermission('permission.eligibility.read')
  @ApiOperation({
    summary: 'Every country and age eligibility rule, enabled or not.',
    description:
      'The table ships empty: with no rows every capability is available everywhere, so the ' +
      'migration that created it changed nothing.',
  })
  @ApiOkResponse({ type: [EligibilityRuleResponse] })
  async list(): Promise<EligibilityRule[]> {
    return this.eligibility.list();
  }

  @Post()
  @RequiresPermission('permission.eligibility.edit')
  @ApiOperation({ summary: 'Write a new rule.' })
  @ApiCreatedResponse({ type: EligibilityRuleResponse })
  async create(
    @CurrentUser() principal: Principal,
    @Body() body: EligibilityRuleBodyDto,
  ): Promise<EligibilityRule> {
    return this.eligibility.create(parseRule(body), principal.id);
  }

  @Put(':id')
  @RequiresPermission('permission.eligibility.edit')
  @ApiOperation({
    summary: 'Replace a rule.',
    description:
      'A replace rather than a patch: a rule is read as a whole — these capabilities, these ' +
      'countries, this age band — and a partial update of one dimension is how a restriction ' +
      'comes to mean something nobody intended.',
  })
  @ApiOkResponse({ type: EligibilityRuleResponse })
  @ApiNotFoundResponse({ description: 'No such rule.' })
  async update(
    @CurrentUser() principal: Principal,
    @Param() params: EligibilityRuleIdParamDto,
    @Body() body: EligibilityRuleBodyDto,
  ): Promise<EligibilityRule> {
    try {
      return await this.eligibility.update(params.id, parseRule(body), principal.id);
    } catch (error) {
      throw asHttp(error);
    }
  }

  @Delete(':id')
  @RequiresPermission('permission.eligibility.edit')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Remove a rule.',
    description:
      'Prefer setting `enabled: false` when lifting a restriction temporarily — the note on the ' +
      'row is the record of why it existed.',
  })
  @ApiNoContentResponse()
  @ApiNotFoundResponse({ description: 'No such rule.' })
  async remove(
    @CurrentUser() principal: Principal,
    @Param() params: EligibilityRuleIdParamDto,
  ): Promise<void> {
    try {
      await this.eligibility.remove(params.id, principal.id);
    } catch (error) {
      throw asHttp(error);
    }
  }
}

/** The shared schema's view of the body — see the header for why there are two. */
function parseRule(body: EligibilityRuleBodyDto): EligibilityRuleInput {
  const parsed = EligibilityRuleInputSchema.safeParse(body);
  if (!parsed.success) {
    throw new ValidationFailedException(fieldErrorsFromZod(parsed.error));
  }
  return parsed.data;
}

function asHttp(error: unknown): Error {
  if (error instanceof EligibilityRuleNotFoundError) return new NotFoundException(error.message);
  if (error instanceof BadRequestException) return error;
  return error as Error;
}
