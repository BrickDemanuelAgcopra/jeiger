/**
 * `/me/verification` — a person's own selfie and ID verification (P70 ·
 * `VER-1`; feature map §30 "Verify").
 *
 * **No `@Requires()`, deliberately.** Verification is a safety feature feature
 * map §29 sells no tier of, so there is no feature key to name; each kind is
 * behind its flag (`photo_verification`, `id_verification`, whose `countries`
 * targeting is §30's "geo rules" / "country availability"), which the service
 * asks. The `@Requires` sweep waives both starts as `universal`.
 *
 * The selfie itself is uploaded first through the ordinary media route
 * (`POST /media`, `ownerType: "verification"`, `ownerId`: your account), so
 * it goes through the same magic-byte check, EXIF strip and re-encode as every
 * other image and never through a second, less careful path.
 */

import { Body, Controller, Get, Post, Req } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';

import {
  buildEntitlementContext,
  type EntitlementRequest,
} from '../../entitlement/can/entitlement-context.js';
import { CurrentUser, type RequestWithPrincipal } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import {
  IdVerificationSessionResponse,
  MyVerificationResponse,
  PersonVerificationAttemptResponse,
  StartIdVerificationDto,
  StartPhotoVerificationDto,
} from './dto/verification.dto.js';
import {
  PersonVerificationService,
  type VerificationActor,
} from './person-verification.service.js';
import { translateVerificationError } from './verification-errors.js';

type ActorRequest = RequestWithPrincipal & EntitlementRequest;

export function verificationActorOf(
  principal: Principal,
  request: ActorRequest,
): VerificationActor {
  return { userId: principal.id, entitlement: buildEntitlementContext(request) };
}

@ApiTags('verification')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'Authentication is required.' })
@Controller({ path: 'me/verification', version: '1' })
export class MeVerificationController {
  constructor(private readonly verification: PersonVerificationService) {}

  @Get()
  @ApiOperation({
    summary:
      'Your photo and ID verification: badges, latest attempts, and whether you can start (VER-1).',
    description:
      '`requiredForDateMode` says whether your region needs a photo verification before Date Mode ' +
      '(`photo_verification_required`). `blockedReason` explains a `canStart: false`, and `retryAt` ' +
      'says when a spent retry window reopens.',
  })
  @ApiOkResponse({ type: MyVerificationResponse })
  async summary(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
  ): Promise<MyVerificationResponse> {
    return this.verification.summary(verificationActorOf(principal, request));
  }

  @Post('photo')
  @ApiOperation({
    summary: 'Start a selfie verification (VER-1).',
    description:
      'The selfie is compared with your profile photos and, unless an administrator has set ' +
      'automatic thresholds, reviewed by a person. The answer is the attempt, usually `processing`.',
  })
  @ApiCreatedResponse({ type: PersonVerificationAttemptResponse })
  @ApiBadRequestResponse({ description: '`invalid_selfie`: not your own verification image.' })
  @ApiForbiddenResponse({ description: '`reason: "flag"`: not available where you are.' })
  @ApiConflictResponse({
    description: '`in_progress`, `already_verified`, or `retry_limit` with `retryAt`.',
  })
  async startPhoto(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Body() body: StartPhotoVerificationDto,
  ): Promise<PersonVerificationAttemptResponse> {
    return translateVerificationError(async () =>
      this.verification.startPhoto(verificationActorOf(principal, request), body.selfieMediaId),
    );
  }

  @Post('id')
  @ApiOperation({
    summary: 'Start a government-ID verification at the provider (VER-1).',
    description:
      'Opens a session at the configured provider (`verification.id_provider`) and answers the URL ' +
      'to finish there. The decision arrives by the provider’s signed webhook.',
  })
  @ApiCreatedResponse({ type: IdVerificationSessionResponse })
  @ApiBadRequestResponse({ description: '`document_not_accepted`, with `acceptedDocuments`.' })
  @ApiForbiddenResponse({ description: '`reason: "flag"`: not available where you are.' })
  @ApiConflictResponse({
    description: '`in_progress`, `already_verified`, or `retry_limit` with `retryAt`.',
  })
  @ApiServiceUnavailableResponse({ description: '`unavailable`: no provider can serve.' })
  async startId(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Body() body: StartIdVerificationDto,
  ): Promise<IdVerificationSessionResponse> {
    return translateVerificationError(async () =>
      this.verification.startId(verificationActorOf(principal, request), body.documentType),
    );
  }
}
