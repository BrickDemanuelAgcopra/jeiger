/**
 * `/api/v1/admin/categories` — feature map §40's "Businesses ▸ Categories"
 * (`TAX-1`, `TAX-3`).
 *
 * Six routes. The one worth explaining is what is *missing*: there is no
 * re-parent and no change-kind. Both silently re-file everything underneath —
 * a subtree moved between kinds disappears from every consumer that filters by
 * kind — so moving a category is a delete and a create, which is a decision
 * somebody makes on purpose rather than a field on a form.
 */

import {
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Patch,
  Post,
  Put,
  Query,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import {
  CategoryCreateSchema,
  CategoryUpdateSchema,
  fieldErrorsFromZod,
  type Category,
  type CategoryNode,
} from '@jeiger/contracts';

import { ValidationFailedException } from '../../../common/exceptions/validation-failed.exception.js';
import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import {
  CategoryAttributeGroupsDto,
  CategoryCreateDto,
  CategoryResponse,
  CategoryUpdateDto,
  ListCategoriesQueryDto,
  TaxonomyIdParamDto,
} from '../dto/taxonomy.dto.js';
import {
  CategoryHasChildrenError,
  CategoryNotFoundError,
  CategoryParentNotFoundError,
  CategoryService,
  CategorySlugTakenError,
} from './category.service.js';

@ApiTags('admin/categories')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/categories', version: '1' })
export class AdminCategoriesController {
  constructor(private readonly categories: CategoryService) {}

  @Get()
  @RequiresPermission('permission.taxonomy.read')
  @ApiOperation({
    summary: 'The hierarchy, flat or nested.',
    description:
      'Unfiltered by status, unlike the consumer route: a console has to be able to see the ' +
      'disabled rows in order to re-enable one.',
  })
  @ApiOkResponse({ type: [CategoryResponse] })
  async list(@Query() query: ListCategoriesQueryDto): Promise<Category[] | CategoryNode[]> {
    const filter = {
      kind: query.kind,
      status: query.status,
      ...(query.parentId === undefined ? {} : { parentId: query.parentId }),
    };
    return query.tree === true ? this.categories.tree(filter) : this.categories.list(filter);
  }

  @Get(':id')
  @RequiresPermission('permission.taxonomy.read')
  @ApiOkResponse({ type: CategoryResponse })
  @ApiNotFoundResponse({ description: 'No such category.' })
  async get(@Param() params: TaxonomyIdParamDto): Promise<Category> {
    try {
      return await this.categories.get(params.id);
    } catch (error) {
      throw asHttp(error);
    }
  }

  @Post()
  @RequiresPermission('permission.taxonomy.edit')
  @ApiOperation({
    summary: 'Add a category.',
    description:
      'A root states its `kind`; a child states its `parentId` and inherits one. Stating both ' +
      'is a 400, because the payload would be able to contradict itself.',
  })
  @ApiCreatedResponse({ type: CategoryResponse })
  @ApiConflictResponse({ description: 'A sibling already uses that slug.' })
  @ApiUnprocessableEntityResponse({ description: 'The parent does not exist.' })
  async create(
    @CurrentUser() principal: Principal,
    @Body() body: CategoryCreateDto,
  ): Promise<Category> {
    const parsed = CategoryCreateSchema.safeParse(body);
    if (!parsed.success) throw new ValidationFailedException(fieldErrorsFromZod(parsed.error));

    try {
      return await this.categories.create(parsed.data, principal.id);
    } catch (error) {
      throw asHttp(error);
    }
  }

  @Patch(':id')
  @RequiresPermission('permission.taxonomy.edit')
  @ApiOperation({ summary: 'Rename, re-slug, re-order or disable a category.' })
  @ApiOkResponse({ type: CategoryResponse })
  @ApiConflictResponse({ description: 'A sibling already uses that slug.' })
  @ApiNotFoundResponse({ description: 'No such category.' })
  async update(
    @CurrentUser() principal: Principal,
    @Param() params: TaxonomyIdParamDto,
    @Body() body: CategoryUpdateDto,
  ): Promise<Category> {
    const parsed = CategoryUpdateSchema.safeParse(body);
    if (!parsed.success) throw new ValidationFailedException(fieldErrorsFromZod(parsed.error));

    try {
      return await this.categories.update(params.id, parsed.data, principal.id);
    } catch (error) {
      throw asHttp(error);
    }
  }

  @Put(':id/attribute-groups')
  @RequiresPermission('permission.taxonomy.edit')
  @ApiOperation({
    summary: 'Which attribute families apply to this category (`TAX-3`).',
    description: 'Replaces the whole set, so the console sends the result rather than a diff.',
  })
  @ApiOkResponse({ type: [String] })
  @ApiNotFoundResponse({ description: 'No such category.' })
  async setAttributeGroups(
    @CurrentUser() principal: Principal,
    @Param() params: TaxonomyIdParamDto,
    @Body() body: CategoryAttributeGroupsDto,
  ): Promise<string[]> {
    try {
      return await this.categories.setAttributeGroups(params.id, body.groupIds, principal.id);
    } catch (error) {
      throw asHttp(error);
    }
  }

  @Delete(':id')
  @RequiresPermission('permission.taxonomy.edit')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Remove a leaf category.',
    description:
      'Refused while it has children. Disabling is the reversible operation and is what a ' +
      'console should offer first — it leaves every business filed under the category intact.',
  })
  @ApiNoContentResponse()
  @ApiConflictResponse({ description: 'The category has children.' })
  @ApiNotFoundResponse({ description: 'No such category.' })
  async remove(
    @CurrentUser() principal: Principal,
    @Param() params: TaxonomyIdParamDto,
  ): Promise<void> {
    try {
      await this.categories.remove(params.id, principal.id);
    } catch (error) {
      throw asHttp(error);
    }
  }
}

function asHttp(error: unknown): Error {
  if (error instanceof CategoryNotFoundError) return new NotFoundException(error.message);
  if (error instanceof CategorySlugTakenError) return new ConflictException(error.message);
  if (error instanceof CategoryHasChildrenError) return new ConflictException(error.message);
  // A well-formed payload naming a parent that does not exist: 422, not 404 —
  // the *category* is what was requested and it is the body that is wrong.
  if (error instanceof CategoryParentNotFoundError) {
    return new UnprocessableEntityException(error.message);
  }
  return error as Error;
}
