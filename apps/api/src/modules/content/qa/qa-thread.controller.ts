/**
 * Everything that changes one Q&A post — `QA-1`, feature map §20.
 *
 * The post-scoped half of the surface; `QaController` owns the listing-scoped
 * half. Declaration order is load-bearing in the same way it is for reviews:
 * `questions/:questionId/...` and `answers/:answerId/...` each end in a literal
 * verb, so no two routes of this controller are the same shape to the router.
 *
 * Every mutating route carries no `@Requires()` and is waived `universal` —
 * see `qa.controller.ts`'s header for why §29 sells no Q&A tier.
 */

import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { QaQuestion } from '@jeiger/contracts';

import { Public } from '../../../common/decorators/public.decorator.js';
import { CurrentUser, type RequestWithPrincipal } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import {
  AnswerIdParamDto,
  AskQuestionDto,
  HelpfulCountResponse,
  QaQuestionResponse,
  QaReportResponse,
  QuestionIdParamDto,
  ReportQaDto,
  VoteHelpfulDto,
  WriteAnswerDto,
} from './dto/qa.dto.js';
import { translate } from './qa.controller.js';
import { QaService } from './qa.service.js';

@ApiTags('qa')
@Controller({ path: 'qa', version: '1' })
export class QaThreadController {
  constructor(private readonly qa: QaService) {}

  /* --------------------------------------------------------------- reading */

  @Get('questions/:questionId')
  @Public()
  @ApiOperation({ summary: 'One question with every answer it has.' })
  @ApiOkResponse({ type: QaQuestionResponse })
  @ApiNotFoundResponse({ description: 'No such question, or its listing is not visible to you.' })
  async get(
    @Param() params: QuestionIdParamDto,
    @Req() request: RequestWithPrincipal,
  ): Promise<QaQuestion> {
    return translate(async () => this.qa.get(params.questionId, request.user ?? null));
  }

  /* --------------------------------------------------------------- answers */

  @Post('questions/:questionId/answers')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Answer a question.',
    description: 'The answerer follows the question, and everyone following it is told.',
  })
  @ApiOkResponse({ type: QaQuestionResponse })
  async answer(
    @Param() params: QuestionIdParamDto,
    @Body() body: WriteAnswerDto,
    @CurrentUser() principal: Principal,
  ): Promise<QaQuestion> {
    return translate(async () => this.qa.answer(params.questionId, principal, body.body));
  }

  @Post('answers/:answerId/helpful')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Mark an answer helpful, or withdraw the vote.',
    description: 'Refused on your own answer: a count you can move yourself is not a signal.',
  })
  @ApiOkResponse({ type: HelpfulCountResponse })
  async vote(
    @Param() params: AnswerIdParamDto,
    @Body() body: VoteHelpfulDto,
    @CurrentUser() principal: Principal,
  ): Promise<HelpfulCountResponse> {
    return translate(async () => ({
      helpfulCount: await this.qa.vote(params.answerId, principal, body.helpful),
    }));
  }

  @Patch('answers/:answerId')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Reword your own answer.' })
  @ApiOkResponse({ type: QaQuestionResponse })
  async editAnswer(
    @Param() params: AnswerIdParamDto,
    @Body() body: WriteAnswerDto,
    @CurrentUser() principal: Principal,
  ): Promise<QaQuestion> {
    return translate(async () => this.qa.edit('answer', params.answerId, principal, body.body));
  }

  @Delete('answers/:answerId')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Withdraw your own answer.',
    description: 'A bodiless tombstone: the question keeps its shape and its other answers.',
  })
  @ApiNoContentResponse()
  async removeAnswer(
    @Param() params: AnswerIdParamDto,
    @CurrentUser() principal: Principal,
  ): Promise<void> {
    await translate(async () => this.qa.remove('answer', params.answerId, principal));
  }

  @Post('answers/:answerId/reports')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Report an answer to Trust & Safety.',
    description:
      'There is no business-side queue: a question is *about* the listing, so its subject may ' +
      'not decide what stays visible (PRD §12 q558).',
  })
  @ApiOkResponse({ type: QaReportResponse })
  async reportAnswer(
    @Param() params: AnswerIdParamDto,
    @Body() body: ReportQaDto,
    @CurrentUser() principal: Principal,
  ): Promise<QaReportResponse> {
    return translate(async () => this.qa.report('answer', params.answerId, principal, body));
  }

  /* ------------------------------------------------------------- questions */

  @Patch('questions/:questionId')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Reword your own question.' })
  @ApiOkResponse({ type: QaQuestionResponse })
  async editQuestion(
    @Param() params: QuestionIdParamDto,
    @Body() body: AskQuestionDto,
    @CurrentUser() principal: Principal,
  ): Promise<QaQuestion> {
    return translate(async () =>
      this.qa.edit('question', params.questionId, principal, body.body),
    );
  }

  @Delete('questions/:questionId')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Withdraw your own question.',
    description:
      'A question nobody answered is removed; one with answers becomes a bodiless tombstone, ' +
      'because the answers are other people’s words.',
  })
  @ApiNoContentResponse()
  async removeQuestion(
    @Param() params: QuestionIdParamDto,
    @CurrentUser() principal: Principal,
  ): Promise<void> {
    await translate(async () => this.qa.remove('question', params.questionId, principal));
  }

  @Put('questions/:questionId/follow')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Be told when this question is answered.' })
  @ApiNoContentResponse()
  async follow(
    @Param() params: QuestionIdParamDto,
    @CurrentUser() principal: Principal,
  ): Promise<void> {
    await translate(async () => this.qa.setFollow(params.questionId, principal, true));
  }

  @Delete('questions/:questionId/follow')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Stop being told about this question.' })
  @ApiNoContentResponse()
  async unfollow(
    @Param() params: QuestionIdParamDto,
    @CurrentUser() principal: Principal,
  ): Promise<void> {
    await translate(async () => this.qa.setFollow(params.questionId, principal, false));
  }

  @Post('questions/:questionId/reports')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Report a question to Trust & Safety.' })
  @ApiOkResponse({ type: QaReportResponse })
  async reportQuestion(
    @Param() params: QuestionIdParamDto,
    @Body() body: ReportQaDto,
    @CurrentUser() principal: Principal,
  ): Promise<QaReportResponse> {
    return translate(async () => this.qa.report('question', params.questionId, principal, body));
  }
}
