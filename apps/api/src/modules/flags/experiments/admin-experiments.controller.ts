/**
 * `/api/v1/admin/experiments` — the experiment manager (TASK-105a ·
 * `FLAG-1`; feature map §37 row 3, §40 System ▸ Experiments).
 *
 * Gated like `/admin/flags`: `@AdminOnly()` plus `permission.flag.read` /
 * `permission.flag.edit` — an experiment runs inside a flag's audience, so
 * whoever may change who sees a feature may change who sees an arm of it.
 * Every write is audited in its own transaction (`ExperimentsService`).
 * No `@Requires()`: PDD §6's pipeline gates users, and these are internal
 * routes (the `/admin/flags` reasoning).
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
  BadRequestException,
  Param,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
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
  ExperimentAssignmentQuerySchema,
  ExperimentInputSchema,
  ExperimentTransitionInputSchema,
  ExperimentUpdateSchema,
  type Experiment,
  type ExperimentAssignmentExplanation,
  type ExperimentList,
  type ExperimentResults,
} from '@jeiger/contracts';
import type { z } from 'zod';

import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import {
  CreateExperimentDto,
  ExperimentAssignmentExplanationResponse,
  ExperimentAssignmentQueryDto,
  ExperimentKeyParamDto,
  ExperimentListResponse,
  ExperimentResponse,
  ExperimentResultsResponse,
  ExperimentTransitionDto,
  UpdateExperimentDto,
} from '../dto/experiments.dto.js';
import { ExperimentsService } from './experiments.service.js';
import { ExperimentRejectedError } from './experiments.types.js';

@ApiTags('admin/experiments')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/experiments', version: '1' })
export class AdminExperimentsController {
  constructor(private readonly experiments: ExperimentsService) {}

  @Get()
  @RequiresPermission('permission.flag.read')
  @ApiOperation({ summary: 'Every experiment, newest first.' })
  @ApiOkResponse({ type: ExperimentListResponse })
  async list(): Promise<ExperimentList> {
    return { items: await this.experiments.list() };
  }

  @Post()
  @RequiresPermission('permission.flag.edit')
  @ApiOperation({
    summary: 'Create an experiment (a draft) on a catalogued surface.',
    description:
      'Two to five of the surface’s variants including its control, shares summing to 10 000 bps, ' +
      'and a goal the surface can count (or null).',
  })
  @ApiCreatedResponse({ type: ExperimentResponse })
  @ApiBadRequestResponse({ description: 'Not an experiment the surface can run (`fieldErrors`).' })
  @ApiConflictResponse({ description: 'The key is taken.' })
  async create(
    @CurrentUser() principal: Principal,
    @Body() body: CreateExperimentDto,
  ): Promise<Experiment> {
    const input = parse(ExperimentInputSchema, body);
    return run(() => this.experiments.create(input, principal.id));
  }

  @Get(':key')
  @RequiresPermission('permission.flag.read')
  @ApiOperation({ summary: 'One experiment.' })
  @ApiOkResponse({ type: ExperimentResponse })
  @ApiNotFoundResponse({ description: 'No such experiment.' })
  async get(@Param() params: ExperimentKeyParamDto): Promise<Experiment> {
    return run(() => this.experiments.get(params.key));
  }

  @Put(':key')
  @RequiresPermission('permission.flag.edit')
  @ApiOperation({
    summary: 'Replace an experiment’s editable fields.',
    description:
      'Arms and goal only as a draft; name, description, audience and traffic until it concludes.',
  })
  @ApiOkResponse({ type: ExperimentResponse })
  @ApiNotFoundResponse({ description: 'No such experiment.' })
  @ApiConflictResponse({ description: 'Concluded, or the arms/goal are frozen.' })
  async update(
    @CurrentUser() principal: Principal,
    @Param() params: ExperimentKeyParamDto,
    @Body() body: UpdateExperimentDto,
  ): Promise<Experiment> {
    const update = parse(ExperimentUpdateSchema, body);
    return run(() => this.experiments.update(params.key, update, principal.id));
  }

  @Delete(':key')
  @RequiresPermission('permission.flag.edit')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete a draft.' })
  @ApiNoContentResponse({ description: 'Deleted.' })
  @ApiConflictResponse({ description: 'It has run; conclude it instead.' })
  async remove(
    @CurrentUser() principal: Principal,
    @Param() params: ExperimentKeyParamDto,
  ): Promise<void> {
    await run(() => this.experiments.remove(params.key, principal.id));
  }

  @Post(':key/status')
  @RequiresPermission('permission.flag.edit')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Start, pause, resume or conclude an experiment.',
    description:
      'draft → running ⇄ paused → concluded. One running or paused experiment per surface. A ' +
      'paused experiment shows everyone the status quo and records nothing.',
  })
  @ApiOkResponse({ type: ExperimentResponse })
  @ApiConflictResponse({ description: 'Not allowed from its state, or the surface is taken.' })
  async transition(
    @CurrentUser() principal: Principal,
    @Param() params: ExperimentKeyParamDto,
    @Body() body: ExperimentTransitionDto,
  ): Promise<Experiment> {
    const input = parse(ExperimentTransitionInputSchema, body);
    return run(() => this.experiments.transition(params.key, input, principal.id));
  }

  @Get(':key/results')
  @RequiresPermission('permission.flag.read')
  @ApiOperation({
    summary: 'Per arm: people exposed, and of them converted after their first exposure.',
  })
  @ApiOkResponse({ type: ExperimentResultsResponse })
  async results(@Param() params: ExperimentKeyParamDto): Promise<ExperimentResults> {
    return run(() => this.experiments.results(params.key));
  }

  @Get(':key/assignment')
  @RequiresPermission('permission.flag.read')
  @ApiOperation({
    summary: 'Would this person be in, and in which arm — and if not, which gate kept them out?',
    description:
      'Give the country, city and platform a request of theirs would carry. Also shows their ' +
      'exposure row, if any.',
  })
  @ApiOkResponse({ type: ExperimentAssignmentExplanationResponse })
  async assignment(
    @Param() params: ExperimentKeyParamDto,
    @Query() query: ExperimentAssignmentQueryDto,
  ): Promise<ExperimentAssignmentExplanation> {
    const parsed = parse(ExperimentAssignmentQuerySchema, query);
    return run(() => this.experiments.explain(params.key, parsed));
  }
}

async function run<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (!(error instanceof ExperimentRejectedError)) throw error;
    if (error.reason === 'not_found') throw new NotFoundException(error.message);
    if (error.reason === 'invalid') throw new BadRequestException(error.message);
    throw new ConflictException({ message: error.message, reason: error.reason });
  }
}

/**
 * The contracts schema over a body the pipe has already shaped. Only the
 * fields sent reach zod: a `class-transformer` instance carries an own
 * `undefined` for every optional field, which a `.strict()` schema refuses.
 */
function parse<T extends z.ZodType>(schema: T, body: object): z.infer<T> {
  const sent = Object.fromEntries(
    Object.entries(body).filter(([, value]) => value !== undefined),
  ) as Record<string, unknown>;
  const parsed = schema.safeParse(JSON.parse(JSON.stringify(sent)));
  if (!parsed.success) {
    throw new BadRequestException({
      message: 'That is not an experiment this surface can run.',
      fieldErrors: parsed.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    });
  }
  return parsed.data;
}
