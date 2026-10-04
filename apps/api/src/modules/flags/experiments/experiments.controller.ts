/**
 * `/api/v1/experiments/*` — the caller's own arms (TASK-105a · `FLAG-1`).
 *
 * **Signed in only.** Unlike `/flags/evaluate`, there is no anonymous answer
 * worth giving: an arm is a hash of a user id, so a visitor is in none.
 *
 * **An arm, never a reason.** `null` means "show the status quo" whether no
 * experiment runs there, the flag keeps the caller out, or the traffic share
 * did — the ADR-015 §7 rule: a client learns *that*, never *why*.
 *
 * **The exposure carries no arm.** The client says which surface it rendered;
 * the server recomputes the arm and records that, so a client cannot put
 * itself in an arm, or count itself in one it was never shown. It is a
 * mutation with no `@Requires()`: it records the caller's own exposure and
 * grants nothing (the sweep waives it `universal`).
 */

import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { ExperimentAssignments, ExperimentExposure } from '@jeiger/contracts';

import {
  ExperimentAssignmentsResponse,
  ExperimentExposureResponse,
  ExperimentHintsDto,
  ExperimentSurfaceParamDto,
} from '../dto/experiments.dto.js';
import { buildFlagContext, type FlagRequestContext } from '../flag-context.js';
import { ExperimentsService } from './experiments.service.js';

@ApiTags('experiments')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'Authentication is required.' })
@Controller({ path: 'experiments', version: '1' })
export class ExperimentsController {
  constructor(private readonly experiments: ExperimentsService) {}

  @Get('assignments')
  @ApiOperation({
    summary: 'Your arm on every experiment surface (FLAG-1).',
    description:
      'Each surface answers a variant or null — the status quo. Records nothing: post an exposure ' +
      'when the arm is actually shown.',
  })
  @ApiOkResponse({ type: ExperimentAssignmentsResponse })
  async assignments(
    @Req() request: FlagRequestContext,
    @Query() hints: ExperimentHintsDto,
  ): Promise<ExperimentAssignments> {
    return {
      assignments: await this.experiments.assignments(
        buildFlagContext(request, { platform: hints.platform, device: hints.device }),
      ),
    };
  }

  @Post(':surface/exposures')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Record that you were shown your arm on a surface (FLAG-1).',
    description:
      'The server works out the arm; the body carries only the client hints. Answers the arm ' +
      'recorded, or null — show the status quo (also when it could not be recorded).',
  })
  @ApiOkResponse({ type: ExperimentExposureResponse })
  async expose(
    @Req() request: FlagRequestContext,
    @Param() params: ExperimentSurfaceParamDto,
    @Body() hints: ExperimentHintsDto,
  ): Promise<ExperimentExposure> {
    const variant = await this.experiments.expose(
      params.surface,
      buildFlagContext(request, { platform: hints.platform, device: hints.device }),
    );
    return { surface: params.surface, variant };
  }
}
