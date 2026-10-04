/**
 * `/api/v1/certified-programs/:programId/estimates` — the fair-price
 * estimate (TASK-106a · `MON-3`; feature map §39 "fair-price estimate tool
 * config"; the consumer surfaces are TASK-106g/h).
 *
 * Public: a typical price range is the kind of thing a visitor deciding
 * whether to ask for a quote should be able to read, and it names nobody —
 * no member, no criterion, no commission. Only an `open` program answers.
 */

import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiNotFoundResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { FairPriceEstimates } from '@jeiger/contracts';

import { Public } from '../../../common/decorators/public.decorator.js';
import { CertifiedProgramsService } from './certified-programs.service.js';
import { EstimatesQueryDto, ProgramIdParamDto } from './partners.dto.js';
import { run } from './partners.http.js';

@ApiTags('certified-programs')
@Controller({ path: 'certified-programs', version: '1' })
export class CertifiedProgramsController {
  constructor(private readonly programs: CertifiedProgramsService) {}

  @Get(':programId/estimates')
  @Public()
  @ApiOperation({ summary: 'An open program’s fair-price ranges for one country.' })
  @ApiOkResponse({ description: 'The `FairPriceEstimates`; an empty list where none are set.' })
  @ApiNotFoundResponse({ description: 'No such open program.' })
  async estimates(
    @Param() params: ProgramIdParamDto,
    @Query() query: EstimatesQueryDto,
  ): Promise<FairPriceEstimates> {
    return run(() => this.programs.estimates(params.programId, query.region));
  }
}
