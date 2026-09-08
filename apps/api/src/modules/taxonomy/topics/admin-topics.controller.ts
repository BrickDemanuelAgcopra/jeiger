/**
 * `/api/v1/admin/topics` — feature map §3's "Topic CRUD, limits, merge tool,
 * trending config" (`TAX-2`).
 *
 * Five routes, and there is no `DELETE`. A topic that has been used is
 * referenced by every event and group that carries it, and the two things an
 * administrator actually wants — "stop offering this" and "these two are the
 * same thing" — are `status: 'disabled'` and the merge. A delete would be the
 * one operation that loses the references `TAX-2` asks the merge tool to
 * preserve.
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
  Query,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import {
  TopicCreateSchema,
  TopicMergeSchema,
  TopicUpdateSchema,
  fieldErrorsFromZod,
  type Topic,
  type TopicMergeResult,
} from '@jeiger/contracts';

import { ValidationFailedException } from '../../../common/exceptions/validation-failed.exception.js';
import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import {
  ListTopicsQueryDto,
  TaxonomyIdParamDto,
  TopicCreateDto,
  TopicMergeDto,
  TopicMergeResultResponse,
  TopicResponse,
  TopicUpdateDto,
} from '../dto/taxonomy.dto.js';
import {
  TopicMergeRefusedError,
  TopicNotFoundError,
  TopicService,
  TopicSlugTakenError,
} from './topic.service.js';

@ApiTags('admin/topics')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/topics', version: '1' })
export class AdminTopicsController {
  constructor(private readonly topics: TopicService) {}

  @Get()
  @RequiresPermission('permission.taxonomy.read')
  @ApiOperation({
    summary: 'Every topic.',
    description:
      '`includeMerged=true` shows the rows a merge left behind, each naming what absorbed it — ' +
      'which is how an operator audits a merge after the fact.',
  })
  @ApiOkResponse({ type: [TopicResponse] })
  async list(@Query() query: ListTopicsQueryDto): Promise<Topic[]> {
    return this.topics.list(query.includeMerged === true);
  }

  @Get(':id')
  @RequiresPermission('permission.taxonomy.read')
  @ApiOkResponse({ type: TopicResponse })
  @ApiNotFoundResponse({ description: 'No such topic.' })
  async get(@Param() params: TaxonomyIdParamDto): Promise<Topic> {
    try {
      return await this.topics.get(params.id);
    } catch (error) {
      throw asHttp(error);
    }
  }

  @Post()
  @RequiresPermission('permission.taxonomy.edit')
  @ApiCreatedResponse({ type: TopicResponse })
  @ApiConflictResponse({ description: 'That slug is taken.' })
  async create(@CurrentUser() principal: Principal, @Body() body: TopicCreateDto): Promise<Topic> {
    const parsed = TopicCreateSchema.safeParse(body);
    if (!parsed.success) throw new ValidationFailedException(fieldErrorsFromZod(parsed.error));

    try {
      return await this.topics.create(parsed.data, principal.id);
    } catch (error) {
      throw asHttp(error);
    }
  }

  @Patch(':id')
  @RequiresPermission('permission.taxonomy.edit')
  @ApiOperation({ summary: 'Rename, re-slug or disable a topic.' })
  @ApiOkResponse({ type: TopicResponse })
  @ApiConflictResponse({ description: 'That slug is taken.' })
  @ApiNotFoundResponse({ description: 'No such topic.' })
  async update(
    @CurrentUser() principal: Principal,
    @Param() params: TaxonomyIdParamDto,
    @Body() body: TopicUpdateDto,
  ): Promise<Topic> {
    const parsed = TopicUpdateSchema.safeParse(body);
    if (!parsed.success) throw new ValidationFailedException(fieldErrorsFromZod(parsed.error));

    try {
      return await this.topics.update(params.id, parsed.data, principal.id);
    } catch (error) {
      throw asHttp(error);
    }
  }

  @Post(':id/merge')
  @RequiresPermission('permission.taxonomy.edit')
  @ApiOperation({
    summary: 'Fold this topic into another, preserving every reference.',
    description:
      'Nothing is deleted: `topic_assignments` are re-pointed at the target and this topic stays ' +
      'as a `merged` row naming it, so an id recorded before the merge still resolves. The ' +
      'response reports how many references moved and how many were already on the target — a ' +
      'merge that silently dropped four of them is exactly what this must not be.',
  })
  @ApiOkResponse({ type: TopicMergeResultResponse })
  @ApiNotFoundResponse({ description: 'No such topic.' })
  @ApiUnprocessableEntityResponse({
    description: 'The merge would be a self-merge, a cycle, or a second merge of a merged topic.',
  })
  async merge(
    @CurrentUser() principal: Principal,
    @Param() params: TaxonomyIdParamDto,
    @Body() body: TopicMergeDto,
  ): Promise<TopicMergeResult> {
    const parsed = TopicMergeSchema.safeParse(body);
    if (!parsed.success) throw new ValidationFailedException(fieldErrorsFromZod(parsed.error));

    try {
      return await this.topics.merge(
        params.id,
        parsed.data.targetId,
        parsed.data.reason ?? null,
        principal.id,
      );
    } catch (error) {
      throw asHttp(error);
    }
  }
}

function asHttp(error: unknown): Error {
  if (error instanceof TopicNotFoundError) return new NotFoundException(error.message);
  if (error instanceof TopicSlugTakenError) return new ConflictException(error.message);
  // A well-formed request that names a merge nobody can make: the payload is
  // what is wrong, not the route.
  if (error instanceof TopicMergeRefusedError) {
    return new UnprocessableEntityException(error.message);
  }
  return error as Error;
}
