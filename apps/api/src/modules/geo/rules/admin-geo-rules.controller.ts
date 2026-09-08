/**
 * `/api/v1/admin/geo-rules` — feature map §4's "Country-specific feature
 * availability → Geo feature flags" (`GEO-1`, PDD §6 step 2).
 *
 * Three routes, and only three, because there are only three things to do with
 * an availability answer: read them, set one, remove one.
 *
 * **`PUT` rather than `POST`, and it upserts.** `UNIQUE (feature_key,
 * location_id)` means there is exactly one answer per capability per place, so
 * "is `event.create.date` available in California?" cannot have two rows. An
 * administrator flipping California from off to on is *editing that answer*; a
 * `POST` that 409'd would make the console go and find the existing row first,
 * for no gain.
 *
 * This is deliberately a sibling of `/admin/eligibility-rules` rather than part
 * of it. Both write PDD §6 step 2, and they answer different questions: that
 * one is about *people* (a country's law, an age band) and this is about
 * *places* (where the product has launched). They are written by different
 * desks and carry different permissions.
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
  Put,
  Query,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import {
  GeoFeatureRuleInputSchema,
  fieldErrorsFromZod,
  type FeatureKey,
  type GeoFeatureRule,
  type GeoFeatureRuleInput,
} from '@jeiger/contracts';

import { ValidationFailedException } from '../../../common/exceptions/validation-failed.exception.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import {
  GeoFeatureRuleBodyDto,
  GeoFeatureRuleResponse,
  ListGeoRulesQueryDto,
  LocationIdParamDto,
} from '../dto/geo.dto.js';
import {
  GeoFeatureRuleNotFoundError,
  GeoFeatureRuleService,
  GeoRuleLocationNotFoundError,
} from './geo-feature-rule.service.js';

@ApiTags('admin/geo-rules')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/geo-rules', version: '1' })
export class AdminGeoRulesController {
  constructor(private readonly rules: GeoFeatureRuleService) {}

  @Get()
  @RequiresPermission('permission.location.read')
  @ApiOperation({
    summary: 'Every regional availability answer.',
    description:
      'The table ships empty: with no rows every capability is available everywhere, so the ' +
      'migration that created it changed nothing. Where a key has any `allowed: true` row it ' +
      'becomes an allow-list — "launched in these five cities" is five rows, not two hundred.',
  })
  @ApiOkResponse({ type: [GeoFeatureRuleResponse] })
  async list(@Query() query: ListGeoRulesQueryDto): Promise<GeoFeatureRule[]> {
    return this.rules.list(query.featureKey as FeatureKey | undefined);
  }

  @Put()
  @RequiresPermission('permission.location.edit')
  @ApiOperation({
    summary: 'Set whether a capability is available at a place.',
    description:
      'Upserts, because `(feature_key, location_id)` has exactly one answer. The most specific ' +
      'node on the caller’s path wins, so `false` on the United States plus `true` on New York ' +
      'City reads as "not in the US except NYC".',
  })
  @ApiOkResponse({ type: GeoFeatureRuleResponse })
  @ApiUnprocessableEntityResponse({ description: 'The rule names a location that does not exist.' })
  async upsert(
    @CurrentUser() principal: Principal,
    @Body() body: GeoFeatureRuleBodyDto,
  ): Promise<GeoFeatureRule> {
    try {
      return await this.rules.upsert(parseRule(body), principal.id);
    } catch (error) {
      throw asHttp(error);
    }
  }

  @Delete(':id')
  @RequiresPermission('permission.location.edit')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Remove an availability answer.',
    description:
      'The capability then follows whatever the next node up says, or — if nothing does — the ' +
      'allow-list rule for its key.',
  })
  @ApiNoContentResponse()
  @ApiNotFoundResponse({ description: 'No such rule.' })
  async remove(
    @CurrentUser() principal: Principal,
    @Param() params: LocationIdParamDto,
  ): Promise<void> {
    try {
      await this.rules.remove(params.id, principal.id);
    } catch (error) {
      throw asHttp(error);
    }
  }
}

function parseRule(body: GeoFeatureRuleBodyDto): GeoFeatureRuleInput {
  const parsed = GeoFeatureRuleInputSchema.safeParse(body);
  if (!parsed.success) throw new ValidationFailedException(fieldErrorsFromZod(parsed.error));
  return parsed.data;
}

function asHttp(error: unknown): Error {
  if (error instanceof GeoFeatureRuleNotFoundError) return new NotFoundException(error.message);
  // A well-formed rule naming a place that is not in the hierarchy: 422, not
  // 404 — the *rule* is what was requested, and it is the payload that is wrong.
  if (error instanceof GeoRuleLocationNotFoundError) {
    return new UnprocessableEntityException(error.message);
  }
  return error as Error;
}
