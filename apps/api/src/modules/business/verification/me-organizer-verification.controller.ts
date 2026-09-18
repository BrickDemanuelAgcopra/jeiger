/**
 * `/me/verification/organizer` — `VER-2`'s organizer verification (P70;
 * feature map §30 row 3, "Business/Organizer | Submit").
 *
 * The workflow is the one P19 built for businesses and licences — one
 * `verifications` table, decided in the existing `/admin/verifications` queue
 * by `permission.business.verify` — with the account as the subject. The
 * evidence is the organizer's own `verification` media (private, never
 * public), checked by `VerificationService.submitOrganizer`.
 *
 * **No `@Requires()`**: verifying yourself as an organizer is how an account
 * acquires standing, not a capability a plan sells, and gating it on a plan
 * would lock the door to the upgrade — the `@Requires` sweep waives the submit
 * as `acquisition`, the reason it gives claiming a listing.
 */

import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Post,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Length,
} from 'class-validator';

import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { VerificationResponse } from '../dto/submission.dto.js';
import type { VerificationRow } from '../entities/verification.entity.js';
import { VerificationRejectedError, VerificationService } from './verification.service.js';

export class SubmitOrganizerVerificationDto {
  @ApiProperty({
    type: [String],
    format: 'uuid',
    description:
      'Your own `verification` media: uploaded with `ownerType: "verification"` and your account id.',
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(10)
  @IsUUID('4', { each: true })
  documentMediaIds!: string[];

  @ApiPropertyOptional({ description: 'A registration or charity number, when there is one.' })
  @IsOptional()
  @IsString()
  @Length(1, 120)
  reference?: string | null;

  @ApiPropertyOptional({ format: 'date-time', description: 'When the document expires.' })
  @IsOptional()
  @IsISO8601()
  expiresAt?: string | null;
}

@ApiTags('verification')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'Authentication is required.' })
@Controller({ path: 'me/verification/organizer', version: '1' })
export class MeOrganizerVerificationController {
  constructor(private readonly verifications: VerificationService) {}

  @Post()
  @ApiOperation({
    summary: 'Ask to be verified as an organizer (VER-2).',
    description:
      'Decided in the verification queue by an administrator holding `permission.business.verify`. ' +
      'One pending request at a time.',
  })
  @ApiCreatedResponse({ type: VerificationResponse })
  @ApiBadRequestResponse({ description: '`invalid_documents`: not your own verification media.' })
  @ApiConflictResponse({ description: 'A request is already pending.' })
  async submit(
    @CurrentUser() principal: Principal,
    @Body() body: SubmitOrganizerVerificationDto,
  ): Promise<VerificationResponse> {
    try {
      return project(
        await this.verifications.submitOrganizer(principal.id, {
          documentMediaIds: body.documentMediaIds,
          ...(body.reference === undefined ? {} : { reference: body.reference }),
          ...(body.expiresAt === undefined ? {} : { expiresAt: body.expiresAt }),
        }),
      );
    } catch (error) {
      if (error instanceof VerificationRejectedError) {
        if (error.reason === 'already_pending') throw new ConflictException(error.message);
        throw new BadRequestException({ message: error.message, reason: error.reason });
      }
      throw error;
    }
  }

  @Get()
  @ApiOperation({ summary: 'Your organizer verification requests and their decisions.' })
  @ApiOkResponse({ type: [VerificationResponse] })
  async mine(@CurrentUser() principal: Principal): Promise<VerificationResponse[]> {
    return (await this.verifications.forOrganizer(principal.id)).map(project);
  }
}

function project(row: VerificationRow): VerificationResponse {
  return {
    id: row.id,
    subjectType: row.subjectType,
    subjectId: row.subjectId,
    kind: row.kind,
    status: row.status,
    documentMediaIds: [...row.documentMediaIds],
    reference: row.reference,
    note: row.note,
    decidedAt: row.decidedAt?.toISOString() ?? null,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}
