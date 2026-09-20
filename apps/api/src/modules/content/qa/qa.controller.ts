/**
 * The Q&A surface — `QA-1`, feature map §20.
 *
 * ## Two controllers, because there are two subjects
 *
 * Reads and the ask hang off the **listing** (`/businesses/:businessId/qa`),
 * because that is how they are read: a business page shows its questions.
 * Everything that changes one post hangs off the **post**
 * (`/qa/questions/:id`, `/qa/answers/:id`), because that is what it changes —
 * the `ReviewsController` split, and the reason it is two classes here is
 * simply that a Nest controller has one path prefix.
 *
 * `QaController` registers `businesses/:p/qa`, `businesses/:p/qa` (POST),
 * `businesses/:p/qa/rules` and `businesses/:p/qa/ai`. None of those shapes
 * exists on `BusinessesController`, which is registered first and owns
 * `businesses/:p`, `businesses/:p/hours`,
 * `businesses/:p/posts` and `businesses/:p/portfolio` — so nothing here is
 * shadowed, and `route-shadowing.e2e.test.ts` is what keeps that true.
 *
 * ## No `@Requires()` on any route, deliberately
 *
 * `FEATURE_KEYS` contains no Q&A key, because feature map §29's entitlement
 * matrix does not sell asking, answering, voting or following as a plan
 * capability — the argument `ReviewsController`, `CollectionsController` and
 * `FollowsController` all record. What §20 *does* ask for is enablement by
 * category and limits, and those are `qa.*` config rows enforced in the
 * service. Every mutating route is therefore waived `universal` in
 * `requires-sweep.e2e.test.ts`, except the AI answer, which is waived
 * `ai-prompt`.
 *
 * **`POST :businessId/qa/ai` runs through `AI_ENGINE`**, and that is where its
 * gate is: `AiService` reads the `ai_prompts` row named by `qa.rag_prompt_key`
 * and asks `can()`'s six steps with **that row's** `feature_key` before any
 * provider is reached (ADR-034 §1). A `@Requires(<key>)` on the route would be
 * a second gate an operator editing the prompt could not see, and the two
 * would disagree the first time somebody changed one.
 *
 * ## `@Public()` on the reads
 *
 * A question about a public business is public. `ContentSubjectRegistry`
 * decides per listing — the Q&A of a draft listing is a 404 without this
 * controller knowing what a listing is — and a signed-out reader simply gets
 * every `can*` boolean false.
 */

import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  GoneException,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  DEFAULT_PAGE_SIZE,
  type QaAiAnswer,
  type QaQuestion,
  type QaRules,
} from '@jeiger/contracts';

import { Public } from '../../../common/decorators/public.decorator.js';
import { CurrentUser, type RequestWithPrincipal } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import {
  AskAiDto,
  AskQuestionDto,
  BusinessIdParamDto,
  QaAiAnswerResponse,
  QaListQueryDto,
  QaQuestionPageResponse,
  QaQuestionResponse,
  QaRulesResponse,
} from './dto/qa.dto.js';
import { QaRagService } from './qa-rag.service.js';
import { QaRefusedError, QaService } from './qa.service.js';

@ApiTags('qa')
@Controller({ path: 'businesses', version: '1' })
export class QaController {
  constructor(
    private readonly qa: QaService,
    private readonly rag: QaRagService,
  ) {}

  /**
   * Declared **before** `:businessId/qa`, which is P54's literal-beside-a-
   * parameterised rule applied within one controller. The two cannot actually
   * collide — they are three segments against two — but the ordering costs
   * nothing and the habit is what stops the next `qa/:something` from 200ing
   * on the wrong handler.
   */
  @Get(':businessId/qa/rules')
  @Public()
  @ApiOperation({
    summary: 'The Q&A rules a composer may not set.',
    description:
      'Whether this caller may ask (the category allows Q&A *and* there is a session) and the ' +
      'two `qa.limits` lengths, which are region-scoped config rows far below the wire ceilings — ' +
      'a form whose `maxlength` came from the ceiling would accept twice what the API takes.',
  })
  @ApiOkResponse({ type: QaRulesResponse })
  @ApiNotFoundResponse({ description: 'No such listing, or it is not visible to you.' })
  async rules(
    @Param() params: BusinessIdParamDto,
    @Req() request: RequestWithPrincipal,
  ): Promise<QaRules> {
    return translate(async () => this.qa.rules(params.businessId, request.user ?? null));
  }

  @Get(':businessId/qa')
  @Public()
  @ApiOperation({
    summary: 'A listing’s questions, each with its most helpful answers.',
    description:
      'Offset-paged; `total` is the published count. Tombstones are absent. ' +
      'How many answers ride on each question is `qa.limits.answersPerQuestion`; ' +
      'the question route returns every one.',
  })
  @ApiOkResponse({ type: QaQuestionPageResponse })
  @ApiNotFoundResponse({ description: 'No such listing, or it is not visible to you.' })
  async list(
    @Param() params: BusinessIdParamDto,
    @Query() query: QaListQueryDto,
    @Req() request: RequestWithPrincipal,
  ): Promise<QaQuestionPageResponse> {
    return translate(async () =>
      this.qa.list(params.businessId, request.user ?? null, {
        limit: query.limit ?? DEFAULT_PAGE_SIZE,
        offset: query.offset ?? 0,
        sort: query.sort ?? 'helpful',
      }),
    );
  }

  @Post(':businessId/qa')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Ask this listing a question.',
    description:
      'Refused with 403 when the listing’s category has no Q&A section (`qa.enabled_categories`) ' +
      'or the day’s allowance is spent (`qa.limits`). The asker follows their own question.',
  })
  @ApiOkResponse({ type: QaQuestionResponse })
  async ask(
    @Param() params: BusinessIdParamDto,
    @Body() body: AskQuestionDto,
    @CurrentUser() principal: Principal,
  ): Promise<QaQuestion> {
    return translate(async () => this.qa.ask(params.businessId, principal, body.body));
  }

  @Post(':businessId/qa/ai')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'A grounded answer over the listing, its answers and its reviews.',
    description:
      '`available: false` whenever no *cited* answer could be produced — AI switched off, no ' +
      'registered `qa.rag_prompt_key` prompt, a refusal, a model slower than `qa.rag_timeout_ms`, ' +
      'or an answer citing nothing that was supplied. An answer always carries at least one citation.',
  })
  @ApiOkResponse({ type: QaAiAnswerResponse })
  async askAi(
    @Param() params: BusinessIdParamDto,
    @Body() body: AskAiDto,
    @CurrentUser() principal: Principal,
  ): Promise<QaAiAnswer> {
    return translate(async () => this.rag.answer(params.businessId, body.question, principal));
  }
}

/**
 * Domain refusals to HTTP.
 *
 * In one place rather than a `try` per handler, and mapped by *reason* rather
 * than by message — `reviews.controller.ts`'s arrangement. An unrecognised
 * error is rethrown untouched so the filter reports a 500 rather than this
 * function guessing.
 *
 * `disabled` is a 503 and not a 403: the flag being off is a property of the
 * deployment, not of the caller, and telling somebody they lack permission to
 * ask a question when nobody on the platform may is a lie a client would
 * render as an upgrade prompt.
 */
export async function translate<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof QaRefusedError) {
      switch (error.reason) {
        case 'not_found': {
          throw new NotFoundException(error.message);
        }
        case 'disabled': {
          throw new ServiceUnavailableException(error.message);
        }
        case 'gone': {
          throw new GoneException(error.message);
        }
        case 'limit': {
          throw new ForbiddenException({ message: error.message, reason: 'quota' });
        }
        case 'category':
        case 'not_author':
        case 'own_answer': {
          throw new ForbiddenException(error.message);
        }
        default: {
          throw new BadRequestException(error.message);
        }
      }
    }
    throw error;
  }
}
