/**
 * `/api/v1/admin/profile-fields` — feature map §40's "Profiles ▸ Field Catalog"
 * (`PROF-3`).
 *
 * Three routes and no `POST` or `DELETE`, which is the whole design: `key` and
 * `type` fix what a stored `profile_field_values.value_json` *means*, so adding
 * a field is a catalogue entry in `@jeiger/contracts` and a review, exactly as
 * adding a config key or a notification template is. What an administrator
 * changes here is everything `PROF-3` actually lists — "options, visibility,
 * required/optional, region availability, premium/filterable flags" — and
 * `status: 'disabled'` is how a field stops being offered without orphaning the
 * answers already given.
 */

import { Body, Controller, Get, NotFoundException, Param, Patch } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { ProfileFieldUpdateSchema, fieldErrorsFromZod, type ProfileField } from '@jeiger/contracts';

import { ValidationFailedException } from '../../../common/exceptions/validation-failed.exception.js';
import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import {
  ProfileFieldIdParamDto,
  ProfileFieldResponse,
  ProfileFieldUpdateDto,
} from '../dto/profile-field.dto.js';
import { ProfileFieldNotFoundError, ProfileFieldService } from './profile-field.service.js';

@ApiTags('admin/profile-fields')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/profile-fields', version: '1' })
export class AdminProfileFieldsController {
  constructor(private readonly fields: ProfileFieldService) {}

  @Get()
  @RequiresPermission('permission.catalog.read')
  @ApiOperation({
    summary: 'The whole catalogue, in feature-map order.',
    description:
      'Thirty rows, seeded from `PROFILE_FIELDS`. Their option *lists* arrive empty — no design ' +
      'document enumerates a gender or a drinking habit — so a fresh installation shows thirty ' +
      'fields waiting for their choices.',
  })
  @ApiOkResponse({ type: [ProfileFieldResponse] })
  async list(): Promise<ProfileField[]> {
    return this.fields.list();
  }

  @Get(':id')
  @RequiresPermission('permission.catalog.read')
  @ApiOkResponse({ type: ProfileFieldResponse })
  @ApiNotFoundResponse({ description: 'No such field.' })
  async get(@Param() params: ProfileFieldIdParamDto): Promise<ProfileField> {
    try {
      return await this.fields.get(params.id);
    } catch (error) {
      throw asHttp(error);
    }
  }

  @Patch(':id')
  @RequiresPermission('permission.catalog.edit')
  @ApiOperation({
    summary: 'Edit a field’s catalogue entry.',
    description:
      'Everything PROF-3 lists, and nothing else: not `key` and not `type`, because a stored ' +
      'answer is shaped by the type and changing it would reinterpret every one already given.',
  })
  @ApiOkResponse({ type: ProfileFieldResponse })
  @ApiNotFoundResponse({ description: 'No such field.' })
  async update(
    @CurrentUser() principal: Principal,
    @Param() params: ProfileFieldIdParamDto,
    @Body() body: ProfileFieldUpdateDto,
  ): Promise<ProfileField> {
    const parsed = ProfileFieldUpdateSchema.safeParse(body);
    if (!parsed.success) throw new ValidationFailedException(fieldErrorsFromZod(parsed.error));

    try {
      return await this.fields.update(params.id, parsed.data, principal.id);
    } catch (error) {
      throw asHttp(error);
    }
  }
}

function asHttp(error: unknown): Error {
  if (error instanceof ProfileFieldNotFoundError) return new NotFoundException(error.message);
  return error as Error;
}
