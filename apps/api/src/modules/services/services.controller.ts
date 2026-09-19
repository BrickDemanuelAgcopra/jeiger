/**
 * The consumer's side of Request a Quote and appointments (P80 · `SVC-1`;
 * feature map §21 "Consumer" column): the questionnaire a category asks, the
 * service suggestion, a business's bookable times, and booking one.
 *
 * **No `@Requires()`, waived `universal` in the sweep, deliberately.** Asking for a
 * quote or an appointment is something every account may do — feature map §29
 * sells `raq` to *businesses*, and a consumer holds no plan that grants it, so
 * `@Requires('raq')` here would refuse every consumer at step 4. The capability
 * in play is the business's, and it is asked service-side of the business
 * (`ServiceTargetsService`: `can('raq')` on the owner's plan, at the act),
 * behind the `services` flag asked directly. The dashboard routes carry
 * `@Requires('raq')` (`BusinessServicesController`).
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
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  ServiceSuggestRequestSchema,
  type Appointment,
  type AppointmentOptions,
  type ServiceQuestion,
  type ServiceSuggestions,
} from '@jeiger/contracts';

import { Public } from '../../common/decorators/public.decorator.js';
import {
  buildEntitlementContext,
  type EntitlementRequest,
} from '../entitlement/can/entitlement-context.js';
import { buildFlagContext, type FlagRequestContext } from '../flags/flag-context.js';
import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import { AppointmentService } from './appointments/appointment.service.js';
import type { ServiceCaller } from './projects/project.service.js';
import { QuestionnaireService } from './questionnaires/questionnaire.service.js';
import { AppointmentRequestDto, QuestionnaireQueryDto, ServiceSuggestDto } from './services.dto.js';
import { answer, ServicesRejectedError } from './services.errors.js';
import { ServiceSuggestionService } from './suggest/service-suggestion.service.js';

/** The slice of the request these routes read. */
export type ServicesHttpRequest = EntitlementRequest &
  FlagRequestContext & {
    geo?: { country?: string; city?: string };
  };

/** Who is asking, from the authenticated request — never from a query parameter. */
export function callerOf(principal: Principal, request: ServicesHttpRequest): ServiceCaller {
  return {
    userId: principal.id,
    country: request.geo?.country ?? null,
    flags: buildFlagContext(request),
  };
}

@ApiTags('services')
@Controller({ version: '1' })
export class ServicesController {
  constructor(
    private readonly questionnaires: QuestionnaireService,
    private readonly suggestions: ServiceSuggestionService,
    private readonly appointments: AppointmentService,
  ) {}

  @Get('services/questionnaire')
  @Public()
  @ApiOperation({
    summary: 'The questions a project in this category is asked (feature map §21 "dynamic form").',
    description:
      'The most specific active questionnaire on the category’s ancestor path; none anywhere asks nothing.',
  })
  @ApiOkResponse({ description: '`{ categoryId, sourceCategoryId, version, questions }`.' })
  async questionnaire(@Query() query: QuestionnaireQueryDto): Promise<{
    categoryId: string;
    sourceCategoryId: string | null;
    version: number | null;
    questions: ServiceQuestion[];
  }> {
    return answer(async () => {
      const resolved = await this.questionnaires.forCategory(query.categoryId);
      return { ...resolved, questions: [...resolved.questions] };
    });
  }

  @Post('services/suggest')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Which category a described job belongs under (feature map §21 "AI service suggestion").',
    description:
      'A model when an administrator has written the `services.suggest` prompt, else the categories’ names and synonyms.',
  })
  @ApiOkResponse({ description: 'Suggestions, best first.' })
  async suggest(
    @CurrentUser() principal: Principal,
    @Req() request: ServicesHttpRequest,
    @Body() body: ServiceSuggestDto,
  ): Promise<ServiceSuggestions> {
    const parsed = ServiceSuggestRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw new ServicesRejectedError('invalid', 'Describe the job in at least three characters.');
    }
    return this.suggestions.suggest(parsed.data.description, {
      ...buildEntitlementContext(request),
      userId: principal.id,
    });
  }

  @Get('businesses/:businessId/appointments/options')
  @Public()
  @ApiOperation({
    summary: 'What can be booked at this business: its link, or JEIGER’s open slots.',
  })
  @ApiOkResponse({ description: 'The mode and, for JEIGER’s calendar, every open slot start.' })
  async appointmentOptions(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Req() request: ServicesHttpRequest,
  ): Promise<AppointmentOptions> {
    return answer(() => this.appointments.options(businessId, buildFlagContext(request)));
  }

  @Post('businesses/:businessId/appointments')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Ask for an appointment on the business’s JEIGER calendar.',
    description: 'The slot is held until the business confirms or declines it.',
  })
  @ApiOkResponse({ description: 'The requested appointment.' })
  async requestAppointment(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @CurrentUser() principal: Principal,
    @Req() request: ServicesHttpRequest,
    @Body() body: AppointmentRequestDto,
  ): Promise<Appointment> {
    return answer(() =>
      this.appointments.request(principal.id, businessId, body, buildFlagContext(request)),
    );
  }
}
