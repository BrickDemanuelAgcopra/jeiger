/**
 * `/api/v1/admin/catalogs` — feature map §40's "Profiles ▸ Prompts & Opening
 * Moves" and §35's Content CMS.
 *
 * The nine catalogues ship **empty**, so this is where every prompt, interest,
 * quality, cause, Opening Move, Question Game question, snooze status and
 * report reason is written. That is the same arrangement notification copy has,
 * and for the same reason: the catalogue of catalogues is code and reviewed;
 * the words inside them are product writing and are not.
 *
 * It carries `permission.catalog.*` rather than `permission.taxonomy.*` because
 * §40 puts the two consoles under different sections — Profiles against
 * Businesses — and the copy in these rows is a content desk's job.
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
} from '@nestjs/swagger';
import {
  CatalogItemCreateSchema,
  CatalogItemUpdateSchema,
  fieldErrorsFromZod,
  type CatalogItem,
} from '@jeiger/contracts';

import { ValidationFailedException } from '../../../common/exceptions/validation-failed.exception.js';
import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import {
  CatalogItemCreateDto,
  CatalogItemIdParamDto,
  CatalogItemResponse,
  CatalogItemUpdateDto,
  ListCatalogItemsQueryDto,
} from '../dto/catalog.dto.js';
import {
  CatalogItemKeyTakenError,
  CatalogItemNotFoundError,
  CatalogService,
} from './catalog.service.js';

@ApiTags('admin/catalogs')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/catalogs', version: '1' })
export class AdminCatalogsController {
  constructor(private readonly catalogs: CatalogService) {}

  @Get()
  @RequiresPermission('permission.catalog.read')
  @ApiOperation({
    summary: 'Every item, in every locale and every state.',
    description:
      'Unlike the consumer route, which serves one locale and active items only: a console has ' +
      'to see the disabled rows and the untranslated ones in order to fix either.',
  })
  @ApiOkResponse({ type: [CatalogItemResponse] })
  async list(@Query() query: ListCatalogItemsQueryDto): Promise<CatalogItem[]> {
    return this.catalogs.list(query.catalog, query.status);
  }

  @Post()
  @RequiresPermission('permission.catalog.edit')
  @ApiOperation({
    summary: 'Write an item.',
    description:
      '`(catalog, key, locale)` is the row’s identity: a translation is another row with the ' +
      'same key, which is why adding a language never alters the table.',
  })
  @ApiCreatedResponse({ type: CatalogItemResponse })
  @ApiConflictResponse({ description: 'That key already exists in that catalogue and locale.' })
  async create(
    @CurrentUser() principal: Principal,
    @Body() body: CatalogItemCreateDto,
  ): Promise<CatalogItem> {
    const parsed = CatalogItemCreateSchema.safeParse(body);
    if (!parsed.success) throw new ValidationFailedException(fieldErrorsFromZod(parsed.error));

    try {
      return await this.catalogs.create(parsed.data, principal.id);
    } catch (error) {
      throw asHttp(error);
    }
  }

  @Patch(':id')
  @RequiresPermission('permission.catalog.edit')
  @ApiOperation({
    summary: 'Edit an item’s copy, order, state or metadata.',
    description:
      'Not its catalogue, key or locale — those are the row’s identity, and a profile that ' +
      'stored `interests: ["hiking"]` would start meaning something else if any of them moved.',
  })
  @ApiOkResponse({ type: CatalogItemResponse })
  @ApiNotFoundResponse({ description: 'No such item.' })
  async update(
    @CurrentUser() principal: Principal,
    @Param() params: CatalogItemIdParamDto,
    @Body() body: CatalogItemUpdateDto,
  ): Promise<CatalogItem> {
    const parsed = CatalogItemUpdateSchema.safeParse(body);
    if (!parsed.success) throw new ValidationFailedException(fieldErrorsFromZod(parsed.error));

    try {
      return await this.catalogs.update(params.id, parsed.data, principal.id);
    } catch (error) {
      throw asHttp(error);
    }
  }

  @Delete(':id')
  @RequiresPermission('permission.catalog.edit')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Remove an item.',
    description:
      '`status: "disabled"` is what a console should offer first: a profile that stored this ' +
      'key renders nothing once the row is gone, where a disabled row still explains itself.',
  })
  @ApiNoContentResponse()
  @ApiNotFoundResponse({ description: 'No such item.' })
  async remove(
    @CurrentUser() principal: Principal,
    @Param() params: CatalogItemIdParamDto,
  ): Promise<void> {
    try {
      await this.catalogs.remove(params.id, principal.id);
    } catch (error) {
      throw asHttp(error);
    }
  }
}

function asHttp(error: unknown): Error {
  if (error instanceof CatalogItemNotFoundError) return new NotFoundException(error.message);
  if (error instanceof CatalogItemKeyTakenError) return new ConflictException(error.message);
  return error as Error;
}
