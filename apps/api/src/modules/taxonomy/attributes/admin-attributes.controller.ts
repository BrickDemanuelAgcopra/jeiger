/**
 * `/api/v1/admin/attribute-groups` — feature map §3's
 * "`categories → attribute_groups → attributes → options` manager; filter
 * mapping" (`TAX-3`).
 *
 * Three levels under one controller, addressed by nesting where the child has
 * no meaning without its parent (`/attribute-groups/:id/attributes`,
 * `/attributes/:id/options`) and flat where it does (editing one option). The
 * eleven groups are seeded; everything below them is written here, because no
 * document names a single amenity.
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
  AttributeGroupWriteSchema,
  AttributeOptionWriteSchema,
  AttributeUpdateSchema,
  AttributeWriteSchema,
  fieldErrorsFromZod,
  type Attribute,
  type AttributeGroup,
  type AttributeGroupWithAttributes,
  type AttributeOption,
} from '@jeiger/contracts';

import { ValidationFailedException } from '../../../common/exceptions/validation-failed.exception.js';
import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { CategoryService } from '../categories/category.service.js';
import {
  AttributeGroupResponse,
  AttributeGroupUpdateDto,
  AttributeGroupWriteDto,
  AttributeOptionResponse,
  AttributeOptionUpdateDto,
  AttributeOptionWriteDto,
  AttributeResponse,
  AttributeUpdateDto,
  AttributeWriteDto,
  ListAttributesQueryDto,
  TaxonomyIdParamDto,
} from '../dto/taxonomy.dto.js';
import {
  AttributeFilterMismatchError,
  AttributeGroupNotFoundError,
  AttributeKeyTakenError,
  AttributeNotFoundError,
  AttributeOptionNotFoundError,
  AttributeService,
} from './attribute.service.js';

@ApiTags('admin/attributes')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/attribute-groups', version: '1' })
export class AdminAttributesController {
  constructor(
    private readonly attributes: AttributeService,
    private readonly categories: CategoryService,
  ) {}

  @Get()
  @RequiresPermission('permission.taxonomy.read')
  @ApiOperation({
    summary: 'Every group with its attributes and their options.',
    description:
      'The whole tree in three queries rather than 1 + n + n·m. It is a few hundred rows and ' +
      'every consumer wants all of them, so paging would be a cost with no payer.',
  })
  @ApiOkResponse({ type: [AttributeGroupResponse] })
  async tree(@Query() query: ListAttributesQueryDto): Promise<AttributeGroupWithAttributes[]> {
    // TASK-291: the category's families *and* only the attributes it is asked
    // about, over the category and its ancestors (`scopeAttributeTree`).
    const scope =
      query.categoryId === undefined
        ? undefined
        : await this.categories.attributeScope(query.categoryId);

    return this.attributes.tree({
      ...(scope === undefined ? {} : { scope }),
      ...(query.status === undefined ? {} : { status: query.status }),
    });
  }

  @Post()
  @RequiresPermission('permission.taxonomy.edit')
  @ApiCreatedResponse({ type: AttributeGroupResponse })
  @ApiConflictResponse({ description: 'That key is taken.' })
  async createGroup(
    @CurrentUser() principal: Principal,
    @Body() body: AttributeGroupWriteDto,
  ): Promise<AttributeGroup> {
    const parsed = AttributeGroupWriteSchema.safeParse(body);
    if (!parsed.success) throw new ValidationFailedException(fieldErrorsFromZod(parsed.error));

    try {
      return await this.attributes.createGroup(parsed.data, principal.id);
    } catch (error) {
      throw asHttp(error);
    }
  }

  @Patch(':id')
  @RequiresPermission('permission.taxonomy.edit')
  @ApiOkResponse({ type: AttributeGroupResponse })
  @ApiNotFoundResponse({ description: 'No such group.' })
  async updateGroup(
    @CurrentUser() principal: Principal,
    @Param() params: TaxonomyIdParamDto,
    @Body() body: AttributeGroupUpdateDto,
  ): Promise<AttributeGroup> {
    const parsed = AttributeGroupWriteSchema.partial().safeParse(body);
    if (!parsed.success) throw new ValidationFailedException(fieldErrorsFromZod(parsed.error));

    try {
      return await this.attributes.updateGroup(params.id, parsed.data, principal.id);
    } catch (error) {
      throw asHttp(error);
    }
  }

  @Delete(':id')
  @RequiresPermission('permission.taxonomy.edit')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Remove a group, its attributes and their options.',
    description:
      'Cascades, because an attribute without its group is not a thing. `status: "disabled"` is ' +
      'the reversible operation and leaves every stored answer intact.',
  })
  @ApiNoContentResponse()
  @ApiNotFoundResponse({ description: 'No such group.' })
  async removeGroup(
    @CurrentUser() principal: Principal,
    @Param() params: TaxonomyIdParamDto,
  ): Promise<void> {
    try {
      await this.attributes.removeGroup(params.id, principal.id);
    } catch (error) {
      throw asHttp(error);
    }
  }

  /* ------------------------------------------------------------ attributes */

  @Post(':id/attributes')
  @RequiresPermission('permission.taxonomy.edit')
  @ApiOperation({
    summary: 'Add an attribute to a group.',
    description:
      '`filterMapping` is its contract with search: `field` is the indexed path P21 queries and ' +
      '`kind` has to suit the type — a `range` filter on a `multi_select` is refused here rather ' +
      'than discovered at query time.',
  })
  @ApiCreatedResponse({ type: AttributeResponse })
  @ApiConflictResponse({ description: 'That key is taken platform-wide.' })
  @ApiNotFoundResponse({ description: 'No such group.' })
  async createAttribute(
    @CurrentUser() principal: Principal,
    @Param() params: TaxonomyIdParamDto,
    @Body() body: AttributeWriteDto,
  ): Promise<Attribute> {
    const parsed = AttributeWriteSchema.safeParse({ ...body, groupId: params.id });
    if (!parsed.success) throw new ValidationFailedException(fieldErrorsFromZod(parsed.error));

    try {
      return await this.attributes.createAttribute(parsed.data, principal.id);
    } catch (error) {
      throw asHttp(error);
    }
  }
}

/**
 * `/api/v1/admin/attributes` — the two levels that are addressable on their own.
 *
 * A second controller rather than a deeper nesting on the first: editing one
 * option through `/admin/attribute-groups/:groupId/attributes/:attributeId/options/:id`
 * makes the client carry two ids it does not need, and both of them are then
 * something the route has to check agree with the third.
 */
@ApiTags('admin/attributes')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/attributes', version: '1' })
export class AdminAttributeItemsController {
  constructor(private readonly attributes: AttributeService) {}

  @Patch(':id')
  @RequiresPermission('permission.taxonomy.edit')
  @ApiOkResponse({ type: AttributeResponse })
  @ApiNotFoundResponse({ description: 'No such attribute.' })
  @ApiUnprocessableEntityResponse({
    description: 'The patch would leave a filter the attribute type cannot execute.',
  })
  async update(
    @CurrentUser() principal: Principal,
    @Param() params: TaxonomyIdParamDto,
    @Body() body: AttributeUpdateDto,
  ): Promise<Attribute> {
    // The cross-field rule holds here only when the payload states both halves;
    // the service re-checks the merged attribute, which is the only place the
    // stored type is known.
    const parsed = AttributeUpdateSchema.safeParse(body);
    if (!parsed.success) throw new ValidationFailedException(fieldErrorsFromZod(parsed.error));

    try {
      return await this.attributes.updateAttribute(params.id, parsed.data, principal.id);
    } catch (error) {
      throw asHttp(error);
    }
  }

  @Delete(':id')
  @RequiresPermission('permission.taxonomy.edit')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiNoContentResponse()
  @ApiNotFoundResponse({ description: 'No such attribute.' })
  async remove(
    @CurrentUser() principal: Principal,
    @Param() params: TaxonomyIdParamDto,
  ): Promise<void> {
    try {
      await this.attributes.removeAttribute(params.id, principal.id);
    } catch (error) {
      throw asHttp(error);
    }
  }

  @Post(':id/options')
  @RequiresPermission('permission.taxonomy.edit')
  @ApiCreatedResponse({ type: AttributeOptionResponse })
  @ApiConflictResponse({ description: 'That key is taken on this attribute.' })
  @ApiNotFoundResponse({ description: 'No such attribute.' })
  async createOption(
    @CurrentUser() principal: Principal,
    @Param() params: TaxonomyIdParamDto,
    @Body() body: AttributeOptionWriteDto,
  ): Promise<AttributeOption> {
    const parsed = AttributeOptionWriteSchema.safeParse(body);
    if (!parsed.success) throw new ValidationFailedException(fieldErrorsFromZod(parsed.error));

    try {
      return await this.attributes.createOption(params.id, parsed.data, principal.id);
    } catch (error) {
      throw asHttp(error);
    }
  }
}

/** `/api/v1/admin/attribute-options` — editing one option by its own id. */
@ApiTags('admin/attributes')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/attribute-options', version: '1' })
export class AdminAttributeOptionsController {
  constructor(private readonly attributes: AttributeService) {}

  @Patch(':id')
  @RequiresPermission('permission.taxonomy.edit')
  @ApiOkResponse({ type: AttributeOptionResponse })
  @ApiNotFoundResponse({ description: 'No such option.' })
  async update(
    @CurrentUser() principal: Principal,
    @Param() params: TaxonomyIdParamDto,
    @Body() body: AttributeOptionUpdateDto,
  ): Promise<AttributeOption> {
    const parsed = AttributeOptionWriteSchema.partial().safeParse(body);
    if (!parsed.success) throw new ValidationFailedException(fieldErrorsFromZod(parsed.error));

    try {
      return await this.attributes.updateOption(params.id, parsed.data, principal.id);
    } catch (error) {
      throw asHttp(error);
    }
  }

  @Delete(':id')
  @RequiresPermission('permission.taxonomy.edit')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiNoContentResponse()
  @ApiNotFoundResponse({ description: 'No such option.' })
  async remove(
    @CurrentUser() principal: Principal,
    @Param() params: TaxonomyIdParamDto,
  ): Promise<void> {
    try {
      await this.attributes.removeOption(params.id, principal.id);
    } catch (error) {
      throw asHttp(error);
    }
  }
}

function asHttp(error: unknown): Error {
  if (
    error instanceof AttributeGroupNotFoundError ||
    error instanceof AttributeNotFoundError ||
    error instanceof AttributeOptionNotFoundError
  ) {
    return new NotFoundException(error.message);
  }
  if (error instanceof AttributeKeyTakenError) return new ConflictException(error.message);
  if (error instanceof AttributeFilterMismatchError) {
    return new UnprocessableEntityException(error.message);
  }
  return error as Error;
}
