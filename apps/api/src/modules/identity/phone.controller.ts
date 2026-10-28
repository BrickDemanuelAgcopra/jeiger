/**
 * `/api/v1/auth/phone/*` and `/api/v1/auth/register/phone` — registration and
 * verification by one-time code (`AUTH-1` phone path, `AUTH-2`).
 *
 * **Two `start` routes, not one route with a `purpose`.** Registering by phone
 * establishes a session, so it is `@Public()`; attaching a number to an existing
 * account is something only its owner may do, so it is not. A single route
 * taking a discriminator would have to be `@Public()` and then look for a
 * session by hand — which is the arrangement that eventually ships without the
 * check. Splitting them makes the deny-by-default guard do the work, and the
 * class is deliberately *not* `@Public()` as a whole so that a route added later
 * is closed until someone says otherwise.
 *
 * **`@OtpThrottle()`, not `@AuthThrottle()`.** `security/throttle-buckets.ts`
 * has held the tighter bucket since P04 waiting for exactly this controller:
 * five requests per five minutes, because every one of them costs real money at
 * the SMS vendor and an unbounded one is both an SMS-pumping fraud and a brute-force
 * path against a six-digit code. It sits *on top of* the per-phone and per-IP
 * hourly ceilings in `OtpThrottle`, which a rate limiter cannot express — those
 * follow the number and the origin, across challenges and across connections.
 *
 * **`@RequiresCaptcha()` on the routes that spend money.** Which actions
 * actually demand a solution is `security.captcha_required_on`, so the decorator
 * states what the route *is* and the config row states whether the check runs.
 *
 * **No `@Requires()`.** The PDD §6 pipeline is P14's, and there is no feature
 * key for "prove you own this phone" — it is a step towards having an account,
 * not a capability a plan grants. The gating that does exist is
 * `RegistrationAvailability`, which is where feature map §1 puts it.
 */

import { Body, Controller, HttpCode, HttpStatus, Post, Req } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiTooManyRequestsResponse,
} from '@nestjs/swagger';

import { Public } from '../../common/decorators/public.decorator.js';
import { OtpThrottle } from '../../security/throttle-buckets.js';
import { rethrowAsHttp } from './auth-error.mapper.js';
import { RequiresCaptcha } from './captcha/captcha.guard.js';
import { CurrentUser } from './current-user.decorator.js';
import { RequestFingerprint } from './crypto/request-fingerprint.js';
import { AuthenticatedUserDto, AuthSessionDto } from './dto/auth.dto.js';
import {
  OtpChallengeDto,
  PhoneOtpResendDto,
  PhoneOtpStartDto,
  PhoneVerificationStartDto,
  RegisterByPhoneDto,
  VerifyPhoneDto,
} from './dto/phone.dto.js';
import { OtpService } from './otp/otp.service.js';
import { PhoneService } from './phone.service.js';
import { buildRequestContext, type ContextualRequest } from './request-context.js';

@ApiTags('auth')
@OtpThrottle()
@ApiTooManyRequestsResponse({
  description:
    'The OTP rate limit was exceeded, or the per-phone / per-IP hourly ceiling was reached. ' +
    'The body carries `retryAfterSeconds` for the second case.',
})
@Controller({ path: 'auth', version: '1' })
export class PhoneController {
  constructor(
    private readonly phones: PhoneService,
    private readonly otp: OtpService,
    private readonly fingerprint: RequestFingerprint,
  ) {}

  @Post('phone/start')
  @Public()
  @RequiresCaptcha('otp_start')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Send a one-time code to register a phone number (AUTH-1, AUTH-2).',
    description:
      'Checks the same country and platform rules the email path does, *before* an SMS is paid ' +
      'for. The response never carries the code. A number that already has an account is refused ' +
      'outright rather than sent a code it could not use — a disclosure accepted knowingly, and ' +
      'bounded by the OTP throttle and the per-phone hourly ceiling.',
  })
  @ApiOkResponse({ type: OtpChallengeDto })
  @ApiBadRequestResponse({ description: 'The number is malformed, or the bot check failed.' })
  @ApiConflictResponse({ description: 'That phone number is already registered.' })
  @ApiForbiddenResponse({ description: 'Registration is closed to this country or platform.' })
  async start(
    @Req() request: ContextualRequest,
    @Body() body: PhoneOtpStartDto,
  ): Promise<OtpChallengeDto> {
    const context = buildRequestContext(request, {
      deviceId: body.device?.deviceId,
      platform: body.device?.platform,
      country: body.country,
      locale: body.locale,
    });

    try {
      return await this.phones.startRegistration(
        {
          phone: body.phone,
          ipHash: this.fingerprint.hashIp(request.ip),
          ...(body.country === undefined ? {} : { country: body.country }),
          ...(body.locale === undefined ? {} : { locale: body.locale }),
        },
        context,
      );
    } catch (error) {
      rethrowAsHttp(error);
    }
  }

  @Post('phone/verify/start')
  // On the route rather than the class: four of the six routes here are
  // `@Public()`, and a class-level `@ApiBearerAuth()` would tell a client that
  // registration needs a token.
  @ApiBearerAuth()
  @RequiresCaptcha('otp_start')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Send a one-time code to attach a number to this account (AUTH-2).',
    description:
      'Requires a session. No registration-availability check: a country that stopped accepting ' +
      'new accounts should not stop its existing users adding a phone number, which would ' +
      'silently strip them of Date Mode. Re-sending to a number this account already holds is ' +
      'allowed; a number belonging to someone else is refused.',
  })
  @ApiOkResponse({ type: OtpChallengeDto })
  @ApiConflictResponse({ description: 'That phone number is already registered.' })
  async startVerification(
    @Req() request: ContextualRequest,
    @CurrentUser('id') userId: string,
    @Body() body: PhoneVerificationStartDto,
  ): Promise<OtpChallengeDto> {
    try {
      return await this.phones.startVerification(
        userId,
        body.phone,
        buildRequestContext(request),
        this.fingerprint.hashIp(request.ip),
      );
    } catch (error) {
      rethrowAsHttp(error);
    }
  }

  @Post('phone/resend')
  @Public()
  @RequiresCaptcha('otp_resend')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Send another copy of a code, by SMS or by voice (AUTH-2).',
    description:
      'Bounded by four separate limits: `auth.otp_resend_limit` per challenge, ' +
      '`auth.otp_resend_cooldown_seconds` between copies, and the per-phone and per-IP hourly ' +
      'ceilings — a resend is a message, so it counts against the origin as well as the number. ' +
      '`channel: "voice"` places a call with the code spoken twice; when no caller id ' +
      'is deployed, or the call fails, the code goes out by SMS instead and the response says ' +
      'which channel was used. Public, because the challenge id is the only thing it acts on and ' +
      'both flows — registration and verification — have to be able to call it.',
  })
  @ApiOkResponse({ type: OtpChallengeDto })
  @ApiBadRequestResponse({ description: 'The challenge expired, or the resend limit was reached.' })
  async resend(
    @Req() request: ContextualRequest,
    @Body() body: PhoneOtpResendDto,
  ): Promise<OtpChallengeDto> {
    try {
      return await this.otp.resend(
        body.challengeId,
        body.channel ?? 'sms',
        this.fingerprint.hashIp(request.ip),
      );
    } catch (error) {
      rethrowAsHttp(error);
    }
  }

  @Post('register/phone')
  @Public()
  @ApiOperation({
    summary: 'Register with a verified phone number and a password (AUTH-1).',
    description:
      'A password is still required: `AUTH-1` offers phone as an alternative identifier, not as ' +
      'an alternative to holding a credential. The account arrives with `phoneVerified: true` — ' +
      'the code is the proof — and with no email address until one is added.',
  })
  @ApiCreatedResponse({ type: AuthSessionDto })
  @ApiBadRequestResponse({ description: 'The code is wrong or expired, or the password is short.' })
  @ApiConflictResponse({ description: 'That phone number is already registered.' })
  @ApiForbiddenResponse({ description: 'Registration is closed to this country or platform.' })
  async registerByPhone(
    @Req() request: ContextualRequest,
    @Body() body: RegisterByPhoneDto,
  ): Promise<AuthSessionDto> {
    const context = buildRequestContext(request, {
      deviceId: body.device?.deviceId,
      platform: body.device?.platform,
      country: body.country,
      locale: body.locale,
    });

    try {
      return await this.phones.registerWithPhone(
        {
          challengeId: body.challengeId,
          code: body.code,
          password: body.password,
          ...(body.displayName === undefined ? {} : { displayName: body.displayName }),
          ...(body.country === undefined ? {} : { country: body.country }),
          ...(body.locale === undefined ? {} : { locale: body.locale }),
        },
        context,
      );
    } catch (error) {
      rethrowAsHttp(error);
    }
  }

  @Post('phone/verify')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Attach a verified phone number to the signed-in account (AUTH-2).',
    description:
      'The precondition for Date Mode (`AUTH-5`). Answers with the account as it now stands, so ' +
      'a settings screen sees `phoneVerified` flip in the same response that made it true.',
  })
  @ApiOkResponse({ type: AuthenticatedUserDto })
  @ApiBadRequestResponse({ description: 'The code is wrong, expired, or out of attempts.' })
  @ApiConflictResponse({ description: 'That phone number is already registered.' })
  async verifyPhone(
    @CurrentUser('id') userId: string,
    @Body() body: VerifyPhoneDto,
  ): Promise<AuthenticatedUserDto> {
    try {
      return await this.phones.confirmPhone(userId, body.challengeId, body.code);
    } catch (error) {
      rethrowAsHttp(error);
    }
  }
}
