/**
 * `/api/v1/admin/category-eligibility` — `TAX-4`, feature map §3's "Eligibility
 * rules per category".
 *
 * Three routes, and only three, because there are only three things to do with
 * an eligibility answer: read them, set one, remove one. The sibling of
 * `/admin/geo-rules` in shape and in argument — `PUT` rather than `POST`
 * because `UNIQUE (category_id, feature_key)` means there is exactly one answer
 * per capability per category, and an administrator flipping *Bars* from off to
 * on is editing that answer rather than filing a second one.
 *
 * Different desks, though, which is why it carries `permission.taxonomy.*` and
 * not `permission.location.*`: a geo rule says where the product has launched,
 * and these say what kind of business a capability is for.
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
  CategoryFeatureEligibilityInputSchema,
  fieldErrorsFromZod,
  type CategoryFeatureEligibility,
} from '@jeiger/contracts';

import { ValidationFailedException } from '../../../common/exceptions/validation-failed.exception.js';
import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import {
  CategoryEligibilityBodyDto,
  CategoryEligibilityResponse,
  ListCategoryEligibilityQueryDto,
  TaxonomyIdParamDto,
} from '../dto/taxonomy.dto.js';
import {
  CategoryEligibilityNotFoundError,
  CategoryEligibilityService,
  EligibilityCategoryNotFoundError,
} from './category-eligibility.service.js';

@ApiTags('admin/category-eligibility')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/category-eligibility', version: '1' })
export class AdminCategoryEligibilityController {
  constructor(private readonly rules: CategoryEligibilityService) {}

  @Get()
  @RequiresPermission('permission.taxonomy.read')
  @ApiOperation({
    summary: 'Every per-category eligibility answer.',
    description:
      'The table ships empty: with no rows no category restricts any capability, so the ' +
      'migration that created it changed nothing. Where a key has any `enabled: true` row it ' +
      'becomes an allow-list — "reservations are for these four category trees" is four rows, ' +
      'not two hundred exclusions.',
  })
  @ApiOkResponse({ type: [CategoryEligibilityResponse] })
  async list(
    @Query() query: ListCategoryEligibilityQueryDto,
  ): Promise<CategoryFeatureEligibility[]> {
    return this.rules.list(query.featureKey);
  }

  @Put()
  @RequiresPermission('permission.taxonomy.edit')
  @ApiOperation({
    summary: 'Set whether a capability is available to a category.',
    description:
      'Upserts. The most specific category on the subject’s path wins, so `false` on ' +
      '*Food & Drink* plus `true` on *Restaurants* reads as "not for food businesses except ' +
      'restaurants". A request whose category the server could not establish is refused.',
  })
  @ApiOkResponse({ type: CategoryEligibilityResponse })
  @ApiUnprocessableEntityResponse({ description: 'The rule names a category that does not exist.' })
  async upsert(
    @CurrentUser() principal: Principal,
    @Body() body: CategoryEligibilityBodyDto,
  ): Promise<CategoryFeatureEligibility> {
    const parsed = CategoryFeatureEligibilityInputSchema.safeParse(body);
    if (!parsed.success) throw new ValidationFailedException(fieldErrorsFromZod(parsed.error));

    try {
      return await this.rules.upsert(parsed.data, principal.id);
    } catch (error) {
      throw asHttp(error);
    }
  }

  @Delete(':id')
  @RequiresPermission('permission.taxonomy.edit')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Remove an eligibility answer.',
    description:
      'The capability then follows whatever the next category up says, or — if nothing does — ' +
      'the allow-list rule for its key.',
  })
  @ApiNoContentResponse()
  @ApiNotFoundResponse({ description: 'No such rule.' })
  async remove(
    @CurrentUser() principal: Principal,
    @Param() params: TaxonomyIdParamDto,
  ): Promise<void> {
    try {
      await this.rules.remove(params.id, principal.id);
    } catch (error) {
      throw asHttp(error);
    }
  }
}

function asHttp(error: unknown): Error {
  if (error instanceof CategoryEligibilityNotFoundError)
    return new NotFoundException(error.message);
  // A well-formed rule naming a category that does not exist: 422, not 404 —
  // the *rule* is what was requested and it is the payload that is wrong.
  if (error instanceof EligibilityCategoryNotFoundError) {
    return new UnprocessableEntityException(error.message);
  }
  return error as Error;
}
