/**
 * `/api/v1/admin/venue-types` — TASK-240 (`TAX-5`, PRD §12 q1347): the Super
 * Admin's registry of venue types, their categories and their two field lists.
 *
 * List, create and edit; no delete. Venues and events hold a type's id, so a
 * type is retired by `status: 'disabled'` — offered to nobody new, still read
 * where it was answered.
 */

import {
  Body,
  ConflictException,
  Controller,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  fieldErrorsFromZod,
  VenueTypePatchSchema,
  VenueTypeWriteSchema,
  type VenueType,
  type VenueTypeList,
} from '@jeiger/contracts';

import { asSubmitted } from '../../../common/dto/as-submitted.js';
import { ValidationFailedException } from '../../../common/exceptions/validation-failed.exception.js';
import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import {
  VenueTypeConflictError,
  VenueTypeNotFoundError,
  VenueTypeService,
} from './venue-type.service.js';
import {
  VenueTypeCreateDto,
  VenueTypeIdParamDto,
  VenueTypeListResponse,
  VenueTypePatchDto,
  VenueTypeResponse,
} from './venue-types.dto.js';

@ApiTags('admin/venue-types')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/venue-types', version: '1' })
export class AdminVenueTypesController {
  constructor(private readonly types: VenueTypeService) {}

  @Get()
  @RequiresPermission('permission.taxonomy.read')
  @ApiOperation({ summary: 'Every venue type, disabled ones too.' })
  @ApiOkResponse({ type: VenueTypeListResponse })
  async list(): Promise<VenueTypeList> {
    return { items: await this.types.listAll() };
  }

  @Post()
  @RequiresPermission('permission.taxonomy.edit')
  @ApiOperation({
    summary: 'Add a venue type.',
    description:
      'Its categories decide which businesses may offer it (none: every venue); its facility ' +
      'fields are what a venue states once, its event fields what an organizer answers per event.',
  })
  @ApiCreatedResponse({ type: VenueTypeResponse })
  @ApiConflictResponse({ description: 'The key is taken.' })
  async create(
    @CurrentUser() principal: Principal,
    @Body() body: VenueTypeCreateDto,
  ): Promise<VenueType> {
    const parsed = VenueTypeWriteSchema.safeParse(asSubmitted(body));
    if (!parsed.success) throw new ValidationFailedException(fieldErrorsFromZod(parsed.error));
    try {
      return await this.types.create(parsed.data, principal.id);
    } catch (error) {
      throw asHttp(error);
    }
  }

  @Patch(':id')
  @RequiresPermission('permission.taxonomy.edit')
  @ApiOperation({
    summary: 'Edit a venue type.',
    description:
      'A field removed from a list is no longer asked; answers already saved under it stay on ' +
      'their rows and are no longer shown.',
  })
  @ApiOkResponse({ type: VenueTypeResponse })
  async update(
    @CurrentUser() principal: Principal,
    @Param() params: VenueTypeIdParamDto,
    @Body() body: VenueTypePatchDto,
  ): Promise<VenueType> {
    const parsed = VenueTypePatchSchema.safeParse(asSubmitted(body));
    if (!parsed.success) throw new ValidationFailedException(fieldErrorsFromZod(parsed.error));
    try {
      return await this.types.update(params.id, parsed.data, principal.id);
    } catch (error) {
      throw asHttp(error);
    }
  }
}

function asHttp(error: unknown): unknown {
  if (error instanceof VenueTypeNotFoundError) return new NotFoundException(error.message);
  if (error instanceof VenueTypeConflictError) {
    return error.field === 'key'
      ? new ConflictException(error.message)
      : new UnprocessableEntityException(error.message);
  }
  return error;
}
