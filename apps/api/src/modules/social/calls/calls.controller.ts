/**
 * Voice and video calls — feature map §19, Consumer "Call" (TASK-104a ·
 * `SOC-3`).
 *
 * ## No `@Requires()` on any route, deliberately
 *
 * `calls` is catalogued with `gates: []` since P08: §29's entitlement matrix
 * sells no calls tier, so there is no feature key to name and inventing one
 * would put a row in `entitlements` every plan had to grant. `CallService`
 * asks the flag itself, for the request's own country, at the two acts that
 * connect somebody (start and accept) — P82b's rule. Ending, declining,
 * reporting and measuring are never gated: a switched-off region must still
 * let a person hang up and report. Every mutating route here is therefore
 * waived `universal` in `requires-sweep.e2e.test.ts`.
 *
 * ## Signalling is not here
 *
 * SDP and ICE travel over `/ws/chat` (`call:join`, `call:signal`) and are
 * never persisted; every state change is one of these `POST`s, so the socket
 * has no write path (the `ChatGateway` rule).
 *
 * ## Declaration order
 *
 * `calls/availability` (literal) before `calls/:callId`; every deeper route
 * ends in a literal segment. `route-shadowing.e2e.test.ts` holds it.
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
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Call, CallAvailability, CallPage, CallSession } from '@jeiger/contracts';

import { CurrentUser, type RequestWithPrincipal } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { resolveSocialContext } from '../social-context.js';
import { translateCallError } from './call-errors.js';
import {
  CallAvailabilityResponse,
  CallConversationParamDto,
  CallHistoryQueryDto,
  CallIdParamDto,
  CallPageResponse,
  CallQualityDto,
  CallReportResponse,
  CallResponse,
  CallSessionResponse,
  EndCallDto,
  ReportCallDto,
  StartCallDto,
} from './call.dto.js';
import { CALL_HISTORY_DEFAULT_LIMIT, CallService } from './call.service.js';

@ApiTags('calls')
@ApiBearerAuth()
@Controller({ version: '1' })
export class CallsController {
  constructor(private readonly calls: CallService) {}

  @Post('conversations/:conversationId/calls')
  @ApiOperation({
    summary: 'Ring the other person in a two-person conversation.',
    description:
      'Answers the call with short-lived relay credentials. A callee already in a call yields a ' +
      'call that is born `ended` with `busy`. Refused 403 `flag` where `calls` is off for this ' +
      'caller in the country the request came from.',
  })
  @ApiCreatedResponse({ type: CallSessionResponse })
  @ApiForbiddenResponse({
    description:
      '`flag`, `not_callable`, `blocked`, `restricted`, `locked`, `no_reply`, `video_off` or `quota`.',
  })
  @ApiNotFoundResponse({ description: 'No such conversation, or one you are not in.' })
  @ApiConflictResponse({ description: '`busy`: you are already in a call.' })
  @ApiServiceUnavailableResponse({ description: 'No relay provider can issue credentials.' })
  async start(
    @CurrentUser() principal: Principal,
    @Req() request: RequestWithPrincipal,
    @Param() params: CallConversationParamDto,
    @Body() body: StartCallDto,
  ): Promise<CallSession> {
    return translateCallError(async () =>
      this.calls.start(principal, params.conversationId, body.media, resolveSocialContext(request)),
    );
  }

  @Get('calls/availability')
  @ApiOperation({
    summary: 'Whether this caller may call from here, and the limits a client draws.',
    description:
      'No credential is issued. `reason` says why not: `flag` (here) or `rtc_unavailable`.',
  })
  @ApiOkResponse({ type: CallAvailabilityResponse })
  async availability(
    @CurrentUser() principal: Principal,
    @Req() request: RequestWithPrincipal,
  ): Promise<CallAvailability> {
    return this.calls.availability(principal, resolveSocialContext(request));
  }

  @Get('calls/:callId')
  @ApiOperation({ summary: 'One call you are a party to. A lapsed ring reads as missed.' })
  @ApiOkResponse({ type: CallResponse })
  @ApiNotFoundResponse({ description: 'No such call, or one you are not a party to.' })
  async get(@CurrentUser() principal: Principal, @Param() params: CallIdParamDto): Promise<Call> {
    return translateCallError(async () => this.calls.get(principal, params.callId));
  }

  @Post('calls/:callId/accept')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Answer a ringing call (the callee only).',
    description: 'Asks `calls` again for the callee’s own country, and answers relay credentials.',
  })
  @ApiOkResponse({ type: CallSessionResponse })
  @ApiConflictResponse({
    description: '`not_ringing` or `call_ended`, with the call as it stands.',
  })
  async accept(
    @CurrentUser() principal: Principal,
    @Req() request: RequestWithPrincipal,
    @Param() params: CallIdParamDto,
  ): Promise<CallSession> {
    return translateCallError(async () =>
      this.calls.accept(principal, params.callId, resolveSocialContext(request)),
    );
  }

  @Post('calls/:callId/decline')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Decline a ringing call (the callee only).' })
  @ApiOkResponse({ type: CallResponse })
  async decline(
    @CurrentUser() principal: Principal,
    @Param() params: CallIdParamDto,
  ): Promise<Call> {
    return translateCallError(async () => this.calls.decline(principal, params.callId));
  }

  @Post('calls/:callId/end')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Hang up, or give up ringing.',
    description:
      'The caller ending a ringing call cancels it; the callee ending one declines it; either ' +
      'ending an answered call hangs up (or, with `reason: failed`, records a failed connection).',
  })
  @ApiOkResponse({ type: CallResponse })
  async end(
    @CurrentUser() principal: Principal,
    @Param() params: CallIdParamDto,
    @Body() body: EndCallDto,
  ): Promise<Call> {
    return translateCallError(async () => this.calls.end(principal, params.callId, body.reason));
  }

  @Post('calls/:callId/report')
  @ApiOperation({
    summary: 'Report a call to Trust & Safety, ending it if it is still live.',
    description:
      'Filed as a `call` case. Never gated: no flag and no country, only trust’s daily ceiling.',
  })
  @ApiCreatedResponse({ type: CallReportResponse })
  async report(
    @CurrentUser() principal: Principal,
    @Req() request: RequestWithPrincipal,
    @Param() params: CallIdParamDto,
    @Body() body: ReportCallDto,
  ): Promise<{ caseId: string; call: Call }> {
    return translateCallError(async () =>
      this.calls.report(
        principal,
        params.callId,
        { reason: body.reason, note: body.note },
        resolveSocialContext(request),
      ),
    );
  }

  @Post('calls/:callId/quality')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Your own measurement of an answered call (feature map §19 "quality monitoring").',
    description: 'One per party per call; a second replaces the first.',
  })
  @ApiNoContentResponse()
  @ApiConflictResponse({ description: '`not_active`: the call was never answered.' })
  async quality(
    @CurrentUser() principal: Principal,
    @Param() params: CallIdParamDto,
    @Body() body: CallQualityDto,
  ): Promise<void> {
    await translateCallError(async () =>
      this.calls.reportQuality(principal, params.callId, {
        rttMs: body.rttMs ?? null,
        jitterMs: body.jitterMs ?? null,
        packetLossPct: body.packetLossPct ?? null,
        bitrateKbps: body.bitrateKbps ?? null,
        setupMs: body.setupMs ?? null,
        relayed: body.relayed ?? null,
      }),
    );
  }

  @Get('me/calls')
  @ApiOperation({ summary: 'Your calls, newest first.' })
  @ApiOkResponse({ type: CallPageResponse })
  async history(
    @CurrentUser() principal: Principal,
    @Query() query: CallHistoryQueryDto,
  ): Promise<CallPage> {
    return this.calls.history(principal, query.limit ?? CALL_HISTORY_DEFAULT_LIMIT, query.cursor);
  }
}
