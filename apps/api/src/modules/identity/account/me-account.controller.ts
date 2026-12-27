/**
 * `/api/v1/me/account/*` — deletion, erasure and the data export (`AUTH-6`).
 *
 * Authenticated, and a controller of its own for the reason `SessionsController`
 * is one: `AuthController` is `@Public()` at the class, and a route that acts on
 * an existing account must not be one edit away from inheriting that.
 *
 * **Restore is not here.** A deleted account cannot authenticate — that is what
 * the status is *for* — so the way back in is a `@Public()` route on
 * `AuthController` holding the single-use token from the deletion email.
 *
 * **Every route is scoped by `principal.id` inside the service**, so a request
 * id belonging to somebody else answers 404 rather than 403: telling the two
 * apart would confirm that the id exists.
 *
 * **No `@Requires()`.** Exercising a data-protection right is not a plan
 * capability, and an entitlement check on one would be the wrong thing in a way
 * a regulator would notice. The same holds for changing an address: an account
 * that could not correct its own recovery credential because of its plan would
 * be an account nobody could get back into.
 *
 * **Confirming a change of address is not here**, for the reason restore is
 * not: the link is clicked from a mail client, and by the time it is clicked
 * the session that asked may be on another device entirely. It is a `@Public()`
 * route on `AuthController` holding the single-use token.
 */

import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
} from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiGoneResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { IsString, IsUUID, Length } from 'class-validator';

import { AuthThrottle, DefaultThrottle } from '../../../security/throttle-buckets.js';
import { rethrowAsHttp } from '../auth-error.mapper.js';
import { CurrentUser } from '../current-user.decorator.js';
import {
  AccountDeletionDto,
  DataRequestDto,
  DataRequestListDto,
  DeleteAccountDto,
  DownloadGrantDto,
  EmailChangeRequestDto,
  EmailChangeStartedDto,
  ErasureRequestedDto,
} from '../dto/account.dto.js';
import {
  AcknowledgementDto,
  ConfirmEmailCodeDto,
  EmailVerificationStatusDto,
} from '../dto/auth.dto.js';
import { EmailVerificationService } from '../email-verification.service.js';
import { InvalidCredentialsError, type Principal } from '../identity.types.js';
import { buildRequestContext, type ContextualRequest } from '../request-context.js';
import { UserStore } from '../user-store.service.js';
import { DataRequestService } from './data-request.service.js';
import { DeletionService } from './deletion.service.js';
import { EmailChangeService } from './email-change.service.js';
import { toDataRequest } from './data-request.mapper.js';

/** `:id` is a uuid, so a malformed one is a 400 rather than a query. */
export class RequestIdParamDto {
  @IsUUID()
  id!: string;
}

/** `:id/:token` — the download link, both segments in the path. */
export class DownloadParamDto extends RequestIdParamDto {
  @IsString()
  @Length(20, 500)
  token!: string;
}

@ApiTags('me/account')
@ApiBearerAuth()
@AuthThrottle()
@ApiUnauthorizedResponse({ description: 'No or invalid access token.' })
@ApiTooManyRequestsResponse({ description: 'The /auth/* rate limit was exceeded.' })
@Controller({ path: 'me/account', version: '1' })
export class MeAccountController {
  constructor(
    private readonly deletion: DeletionService,
    private readonly requests: DataRequestService,
    private readonly emailChange: EmailChangeService,
    private readonly users: UserStore,
    private readonly verification: EmailVerificationService,
  ) {}

  /*
   * The signed-in twin of `POST /auth/verify-email/resend`. Somebody who has
   * just registered is already signed in, so asking them to type the address
   * they typed a moment ago is a step that proves nothing; this resends to the
   * account's own address. An address already verified, or none, is still a 202
   * with nothing sent. A code asked for too soon is a 429 that says how long to
   * wait: the caller is the account, so there is nothing to disclose.
   */
  @Post('email/verification')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Send a new verification code to this account’s own address (AUTH-3).',
    description:
      'Sends nothing when the address is already verified or the account has none. A code asked ' +
      'for within the cooldown, or past the resend limit, is a 429 with `retryAfterSeconds`.',
  })
  @ApiAcceptedResponse({ type: AcknowledgementDto })
  async resendVerification(
    @Req() request: ContextualRequest,
    @CurrentUser() principal: Principal,
  ): Promise<AcknowledgementDto> {
    const user = await this.require(principal);
    try {
      await this.verification.resendTo(user, request.ip);
    } catch (error) {
      rethrowAsHttp(error);
    }
    return { accepted: true };
  }

  /*
   * Read by the confirm page when it opens and while it waits, so an address
   * confirmed on another device moves that page on. Ordinary reading, hence the
   * default bucket rather than this controller's.
   */
  @Get('email/verification')
  @DefaultThrottle()
  @ApiOperation({ summary: 'Whether this account’s address is confirmed (AUTH-3).' })
  @ApiOkResponse({ type: EmailVerificationStatusDto })
  async verificationStatus(
    @CurrentUser() principal: Principal,
  ): Promise<EmailVerificationStatusDto> {
    return this.verification.status(await this.require(principal));
  }

  @Post('email/verification/confirm')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Confirm this account’s address with the emailed code (AUTH-3).',
    description:
      'Refusals carry `reason`: `invalid`, `expired` or `attempts_exhausted` (ask for a new code). ' +
      'Answers 200 when the address is already confirmed.',
  })
  @ApiOkResponse({ type: EmailVerificationStatusDto })
  @ApiBadRequestResponse({ description: 'That code is not correct or has expired.' })
  async confirmVerification(
    @CurrentUser() principal: Principal,
    @Body() body: ConfirmEmailCodeDto,
  ): Promise<EmailVerificationStatusDto> {
    try {
      const user = await this.verification.confirm(await this.require(principal), body.code);
      return await this.verification.status(user);
    } catch (error) {
      rethrowAsHttp(error);
    }
  }

  @Post('email')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Move this account to a different email address (AUTH-3).',
    description:
      'Nothing changes until the new address is confirmed through the link this sends — an ' +
      'address adopted before it is proved reachable is a typo that locks somebody out ' +
      'permanently. A warning also goes to the current address, which is the one place ' +
      'somebody who has the session but not the inbox cannot reach. The answer is the same ' +
      'whether or not the address is already registered: this route is not an account-existence ' +
      'oracle.',
  })
  @ApiAcceptedResponse({ type: EmailChangeStartedDto })
  @ApiUnauthorizedResponse({ description: 'The account has a password and it was not re-entered.' })
  async changeEmail(
    @Req() request: ContextualRequest,
    @CurrentUser() principal: Principal,
    @Body() body: EmailChangeRequestDto,
  ): Promise<EmailChangeStartedDto> {
    try {
      return await this.emailChange.request(
        await this.require(principal),
        body.email,
        body.password,
        buildRequestContext(request),
      );
    } catch (error) {
      rethrowAsHttp(error);
    }
  }

  @Delete()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Delete this account, with a restore window (AUTH-6).',
    description:
      'Business account closure is the same call. The account is signed out everywhere ' +
      'including this device, and an email carries the link that undoes it. After ' +
      '`restoreUntil` nobody, support included, can bring it back.',
  })
  @ApiOkResponse({ type: AccountDeletionDto })
  @ApiConflictResponse({ description: 'Already scheduled for deletion.' })
  async remove(
    @Req() request: ContextualRequest,
    @CurrentUser() principal: Principal,
    @Body() body: DeleteAccountDto,
  ): Promise<AccountDeletionDto> {
    try {
      return await this.deletion.requestDeletion(
        await this.require(principal),
        body.password,
        body.reason,
        buildRequestContext(request),
      );
    } catch (error) {
      rethrowAsHttp(error);
    }
  }

  @Post('erasure')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Waive the restore window and erase now (AUTH-6).',
    description:
      'Only valid on an account that is already deleted: the window is the safety net, and ' +
      'removing it is a second, separate decision. The erasure runs across every store and ' +
      'leaves one append-only receipt in `admin_audit`.',
  })
  @ApiAcceptedResponse({ type: ErasureRequestedDto })
  @ApiConflictResponse({ description: 'The account is not scheduled for deletion.' })
  async eraseNow(
    @Req() request: ContextualRequest,
    @CurrentUser() principal: Principal,
  ): Promise<ErasureRequestedDto> {
    try {
      return await this.deletion.requestImmediateErasure(
        await this.require(principal),
        buildRequestContext(request),
      );
    } catch (error) {
      rethrowAsHttp(error);
    }
  }

  @Post('exports')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Ask for a copy of everything JEIGER holds (AUTH-6).',
    description:
      'Built by a background job; an email carries the link when it is ready. Asking again ' +
      'while one is building returns the same request rather than starting a second build, and ' +
      '`privacy.export_cooldown_hours` bounds how often a new one may be started.',
  })
  @ApiAcceptedResponse({ type: DataRequestDto })
  @ApiTooManyRequestsResponse({
    description: 'Asked for too recently; `retryAfterSeconds` says when.',
  })
  async requestExport(
    @Req() request: ContextualRequest,
    @CurrentUser() principal: Principal,
  ): Promise<DataRequestDto> {
    try {
      const user = await this.require(principal);
      const created = await this.requests.requestExport(
        user.id,
        user.country,
        buildRequestContext(request),
      );
      return toDataRequest(created);
    } catch (error) {
      rethrowAsHttp(error);
    }
  }

  @Get('requests')
  @ApiOperation({ summary: 'Every data request this account has made (AUTH-6).' })
  @ApiOkResponse({ type: DataRequestListDto })
  async listRequests(@CurrentUser('id') userId: string): Promise<DataRequestListDto> {
    const rows = await this.requests.listFor(userId);
    return { requests: rows.map((row) => toDataRequest(row)) };
  }

  @Get('exports/:id/:token')
  @ApiOperation({
    summary: 'Redeem an export download token (AUTH-6).',
    description:
      'Answers a signed URL valid for five minutes. The token in the emailed link lives for ' +
      '`privacy.export_download_ttl_hours`; this is what turns it into a bucket URL, so the ' +
      'object store never sees a long-lived signature.',
  })
  @ApiOkResponse({ type: DownloadGrantDto })
  @ApiNotFoundResponse({ description: 'No such download.' })
  @ApiConflictResponse({ description: 'Still being prepared.' })
  @ApiGoneResponse({ description: 'The download window has closed and the file is gone.' })
  async download(
    @CurrentUser('id') userId: string,
    @Param() params: DownloadParamDto,
  ): Promise<DownloadGrantDto> {
    try {
      const grant = await this.requests.redeemDownload(userId, params.id, params.token);
      return { url: grant.url, expiresAt: grant.expiresAt.toISOString() };
    } catch (error) {
      rethrowAsHttp(error);
    }
  }

  /** The account row behind the principal. See `MeMfaController.require`. */
  private async require(principal: Principal) {
    const user = await this.users.findById(principal.id);
    if (user === null) throw new InvalidCredentialsError();
    return user;
  }
}
