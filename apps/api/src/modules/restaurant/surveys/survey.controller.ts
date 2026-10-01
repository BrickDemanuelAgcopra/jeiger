/**
 * The guest experience survey's two doors (P85d · `REV-3`; feature map §16 row
 * 8): the guest's, opened by the link they were texted, and the venue's, on its
 * dashboard.
 *
 * **The guest's is `@Public()` and the token is the whole credential.** ADR-054's
 * recipe and P46's route shape: throttled in the token-guessing bucket, waived
 * `signed-callback` in the `@Requires` sweep, and `?t=` is the one query
 * parameter already in `SENSITIVE_KEYS`. Reading never spends the link — the
 * answer does — and `@RequiresIdempotencyKey()` on the answer is what makes a
 * guest's retry over a patchy connection replay the same 200 rather than earn a
 * 409 for something they did once.
 *
 * **The venue's asks `permission.reservation.manage` at the business and no
 * plan.** §29's matrix sells no tier of a survey, so there is no `@Requires()`
 * here and none was invented: a feature key no plan grants would refuse every
 * account at `can()`'s `plan` step (P83a, q543). The capability is the
 * `guest_survey` flag and the service asks it.
 *
 * `GET …/surveys/summary` is declared **before** nothing at all — there is no
 * parameterised sibling — but it is declared first anyway, because the day one
 * is added is the day P54's rule would otherwise be learned again.
 */

import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type {
  BusinessSurveyDashboard,
  BusinessSurveyResponse,
  GuestSurveyView,
  OrganizationSurveyDashboard,
} from '@jeiger/contracts';

import { Public } from '../../../common/decorators/public.decorator.js';
import { RequiresIdempotencyKey } from '../../../infra/idempotency/idempotency.decorator.js';
import { InvitationThrottle } from '../../../security/throttle-buckets.js';
import { RequiresPermission } from '../../config/rbac/roles.guard.js';
import { answer } from '../restaurant.errors.js';
import { RESERVATION_PERMISSION } from '../restaurant-capabilities.service.js';
import { SurveyAnswerBodyDto, StatusTokenQueryDto, SurveyListQueryDto } from '../restaurant.dto.js';
import { OrganizationSurveysService } from './organization-surveys.service.js';
import { SurveyService } from './survey.service.js';

const SCOPE = { scopeParam: 'businessId' } as const;

@ApiTags('guest-survey')
@InvitationThrottle()
@Controller({ path: 'surveys', version: '1' })
export class SurveyController {
  constructor(private readonly surveys: SurveyService) {}

  @Get()
  @Public()
  @ApiOperation({
    summary: 'The survey behind a texted link.',
    description:
      'A forged or unknown token is 404; an expired link still reads (and says so) — only the answer is refused 410.',
  })
  @ApiOkResponse({ description: 'The survey, its questions and its state.' })
  async view(@Query() query: StatusTokenQueryDto): Promise<GuestSurveyView> {
    return answer(() => this.surveys.viewByToken(query.t));
  }

  @Post('answer')
  @Public()
  @HttpCode(HttpStatus.OK)
  @RequiresIdempotencyKey()
  @ApiOperation({
    summary: 'Answer the survey.',
    description:
      'Once: a second answer is 409 `survey_answered`, and a link past its date is 410 `survey_expired`. A value the survey did not ask for is a 400 naming its field.',
  })
  @ApiOkResponse({ description: 'The answered survey.' })
  async submit(@Body() body: SurveyAnswerBodyDto): Promise<GuestSurveyView> {
    return answer(() => this.surveys.answerByToken(body.t, body.answer));
  }
}

@ApiTags('business-surveys')
@ApiBearerAuth()
@Controller({ path: 'businesses/:businessId/surveys', version: '1' })
export class BusinessSurveysController {
  constructor(private readonly surveys: SurveyService) {}

  /* ----------------------------------------------------- literal routes first */

  @Get('summary')
  @RequiresPermission(RESERVATION_PERMISSION, SCOPE)
  @ApiOperation({
    summary: 'The venue’s survey figures, and the written summary if there is a current one.',
    description:
      'Every figure is recomputed from the answers inside `survey.summary_window_days`. `summary` is null until somebody writes the prompt `survey.summary_prompt_key` names.',
  })
  @ApiOkResponse({ description: 'The dashboard.' })
  async summary(
    @Param('businessId', ParseUUIDPipe) businessId: string,
  ): Promise<BusinessSurveyDashboard> {
    return answer(() => this.surveys.dashboardFor(businessId));
  }

  @Get()
  @RequiresPermission(RESERVATION_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'The venue’s surveys, newest first.' })
  @ApiOkResponse({ description: '`{ items, total }`.' })
  async list(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Query() query: SurveyListQueryDto,
  ): Promise<{ items: BusinessSurveyResponse[]; total: number }> {
    return answer(() =>
      this.surveys.listForBusiness(
        businessId,
        { limit: query.limit ?? 50, offset: query.offset ?? 0 },
        query.answered === true,
      ),
    );
  }
}

/**
 * P101b · `ADS-3`: §27 row 1's multi-location survey figures. The venue
 * dashboard's permission, asked **at the organization**, so a grant at one
 * location group does not open every location's figures.
 */
@ApiTags('business-surveys')
@ApiBearerAuth()
@Controller({ path: 'organizations/:organizationId/surveys', version: '1' })
export class OrganizationSurveysController {
  constructor(private readonly surveys: OrganizationSurveysService) {}

  @Get('summary')
  @RequiresPermission(RESERVATION_PERMISSION, { scopeParam: 'organizationId' })
  @ApiOperation({
    summary: 'Survey figures for every active location, and all of them together.',
    description:
      'Recomputed from the answers inside `survey.summary_window_days`. A location whose ' +
      'market has surveys switched off is `available: false` and not counted.',
  })
  @ApiOkResponse({ description: 'The figures.' })
  async summary(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
  ): Promise<OrganizationSurveyDashboard> {
    return answer(() => this.surveys.dashboardFor(organizationId));
  }
}
