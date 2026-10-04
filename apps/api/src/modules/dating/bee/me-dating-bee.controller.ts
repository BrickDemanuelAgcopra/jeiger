/**
 * `/api/v1/me/dating/bee` — Dates powered by Bee for a member (P105b · `DATE-7`;
 * feature map §15; ADR-161). The clients are TASK-105c's.
 *
 * - `GET /me/dating/bee` — `{ offered: false }` outside the pilot; inside it,
 *   the live questions, your answers and whether they are complete.
 * - `PUT /me/dating/bee/answers` — answer some questions.
 * - `GET /me/dating/bee/proposals` — the people Bee proposes; the first read of
 *   a UTC day draws them.
 * - `POST /me/dating/bee/proposals/:proposalId` — accept or decline. Both
 *   accepting is a match.
 *
 * **No `@Requires()`**: feature map §29 sells no tier of Bee (q543), so the
 * capability is the pilot — the `bee` arm of the `bee_pilot` experiment, the
 * flag's invite list and countries inside it — asked by `BeePilotGate` in the
 * service, and the sweep waives both mutating routes `universal`. Declining is
 * never gated.
 */

import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Put, Req } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import {
  BeeAnswersInputSchema,
  type BeeHome,
  type BeeProposalPage,
  type BeeRespondResult,
} from '@jeiger/contracts';

import type { EntitlementRequest } from '../../entitlement/can/entitlement-context.js';
import { CurrentUser, type RequestWithPrincipal } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { translateDatingError } from '../dating-errors.js';
import {
  BeeAnswersDto,
  BeeHomeResponse,
  BeeProposalPageResponse,
  BeeProposalParamDto,
  BeeRespondDto,
  BeeRespondResponse,
} from '../dto/bee.dto.js';
import { actorOf } from '../preferences/me-dating-filters.controller.js';
import { BeeService } from './bee.service.js';
import { parseOrInvalid } from './bee-parse.js';

type ActorRequest = RequestWithPrincipal & EntitlementRequest;

@ApiTags('dating')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'Authentication is required.' })
@Controller({ path: 'me/dating/bee', version: '1' })
export class MeDatingBeeController {
  constructor(private readonly bee: BeeService) {}

  @Get()
  @ApiOperation({
    summary: 'Whether Bee is offered to you, and its questionnaire (DATE-7).',
    description:
      'Outside the invite-only pilot this is `{ "offered": false }` and nothing else. Inside it: ' +
      'the live questions in every language (pick yours), your answers to them, and whether ' +
      'every required one is answered — Bee proposes nobody until it is.',
  })
  @ApiOkResponse({ type: BeeHomeResponse })
  async home(@CurrentUser() principal: Principal, @Req() request: ActorRequest): Promise<BeeHome> {
    return translateDatingError(async () => this.bee.home(actorOf(principal, request)));
  }

  @Put('answers')
  @ApiOperation({
    summary: 'Answer Bee’s questions (DATE-7).',
    description:
      'Each answer replaces your previous one to that question; questions you leave out keep ' +
      'theirs. A choice question is answered with option keys (exactly one for `single`), a ' +
      'scale with a whole number 1–5. Answers are choices only — Bee never asks for free text.',
  })
  @ApiOkResponse({ type: BeeHomeResponse })
  @ApiBadRequestResponse({ description: 'An answer does not fit its question (`fieldErrors`).' })
  @ApiForbiddenResponse({ description: 'You are not in the pilot (`reason: "flag"`).' })
  async answer(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Body() body: BeeAnswersDto,
  ): Promise<BeeHome> {
    const input = parseOrInvalid(BeeAnswersInputSchema, {
      answers: body.answers.map((answer) => ({
        questionKey: answer.questionKey,
        value: answer.value,
      })),
    });
    return translateDatingError(async () =>
      this.bee.saveAnswers(actorOf(principal, request), input),
    );
  }

  @Get('proposals')
  @ApiOperation({
    summary: 'The people Bee proposes to you (DATE-7).',
    description:
      'The first read of a UTC day draws up to `bee.daily_proposals` people from the same pool ' +
      'the People deck uses, all of them in the pilot with a complete questionnaire, chosen by a ' +
      'model over your answers and theirs (`rankedBy: "model"`, with a reason) or — when no ' +
      'model can answer — by how alike your answers are (`rankedBy: "answers"`). Lists today’s ' +
      'and every still-open proposal. `reason` says why nothing could be drawn.',
  })
  @ApiOkResponse({ type: BeeProposalPageResponse })
  @ApiForbiddenResponse({
    description: 'You are not in the pilot (`reason: "flag"`), or Date Mode is off (`"mode"`).',
  })
  @ApiServiceUnavailableResponse({ description: 'Blocks or visibility could not be read.' })
  async proposals(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
  ): Promise<BeeProposalPage> {
    return translateDatingError(async () => this.bee.proposals(actorOf(principal, request)));
  }

  @Post('proposals/:proposalId')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Accept or decline a Bee proposal (DATE-7).',
    description:
      'When both of you accept, it is a match (`matched: true`, `proposal.matchId`) with the ' +
      'usual first-move timer and chat. Declining closes it for both and is never refused. The ' +
      'same answer twice changes nothing; the other answer after one was given is 409.',
  })
  @ApiOkResponse({ type: BeeRespondResponse })
  @ApiForbiddenResponse({ description: 'Accepting outside the pilot, or with Date Mode off.' })
  @ApiNotFoundResponse({ description: 'No such proposal, or that person is not available.' })
  @ApiConflictResponse({ description: 'Expired, closed, or already answered the other way.' })
  async respond(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: BeeProposalParamDto,
    @Body() body: BeeRespondDto,
  ): Promise<BeeRespondResult> {
    return translateDatingError(async () =>
      this.bee.respond(actorOf(principal, request), params.proposalId, body.response),
    );
  }
}
