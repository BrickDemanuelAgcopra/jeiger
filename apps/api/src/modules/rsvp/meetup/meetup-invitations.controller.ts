/**
 * A Meetup's hosts invite people by email (TASK-174 · `NOT-3`; PRD §12
 * q1277–q1279; PDD §8.13). Under `/events/:eventId/guests`, beside
 * `MeetupGuestsController`.
 *
 * - `POST invitations/preview` — a `multipart/form-data` file (`file`, CSV or
 *   XLSX) or a JSON `{ text }`; answers rows and per-line problems, stores
 *   nothing. Multer holds the file in memory with a hard ceiling of 5 MB, one
 *   file; `event.guest_import_max_bytes` is the real limit, checked next.
 * - `POST invitations` — `{ rows }`, an `Idempotency-Key`: the guests are made
 *   and each invitation enqueued.
 * - `POST :guestId/resend`, `POST :guestId/link`, `POST :guestId/new-link`.
 *
 * Every route is the hosts' (`@Requires('event.guest_import')`, the service
 * asks the role); `link` is a POST because it opens a sealed token and is
 * audited by nothing but must never be cached or prefetched.
 */

import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiConsumes,
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import {
  MEETUP_INVITATIONS_MAX_ROWS,
  MeetupInvitationsWriteSchema,
  type GuestImportPreview,
  type MeetupInvitationsResult,
  type MeetupInviteLink,
} from '@jeiger/contracts';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';

import { RequiresIdempotencyKey } from '../../../infra/idempotency/idempotency.decorator.js';
import { Requires } from '../../entitlement/can/requires.decorator.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { RsvpEventParamDto } from '../dto/rsvp.dto.js';
import { parse } from '../rsvp.controller.js';
import { RsvpRejectedError, translateRsvpError } from '../rsvp-errors.js';
import { MeetupGuestParamDto } from './meetup-guests.controller.js';
import { MeetupInvitationService } from './meetup-invitation.service.js';

/** Multer's own ceiling; the configured limit is checked by the service. */
export const GUEST_IMPORT_UPLOAD_OPTIONS = {
  limits: { fileSize: 5_242_880, files: 1, fields: 4 },
} as const;

interface UploadedGuestFile {
  readonly buffer: Buffer;
}

export class GuestImportTextDto {
  @ApiPropertyOptional({ description: 'Typed lines: `Name <email>`, `email, name`…' })
  @IsOptional()
  @IsString()
  @MaxLength(200_000)
  text?: string;
}

export class GuestInviteRowDto {
  @ApiProperty() @IsString() @MaxLength(80) name!: string;
  @ApiProperty() @IsString() @MaxLength(254) email!: string;
}

export class MeetupInvitationsDto {
  @ApiProperty({ type: [GuestInviteRowDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MEETUP_INVITATIONS_MAX_ROWS)
  @ValidateNested({ each: true })
  @Type(() => GuestInviteRowDto)
  rows!: GuestInviteRowDto[];
}

@ApiTags('events')
@ApiBearerAuth()
@Controller({ path: 'events/:eventId/guests', version: '1' })
export class MeetupInvitationsController {
  constructor(private readonly invitations: MeetupInvitationService) {}

  @Post('invitations/preview')
  @HttpCode(HttpStatus.OK)
  @Requires('event.guest_import')
  @UseInterceptors(FileInterceptor('file', GUEST_IMPORT_UPLOAD_OPTIONS))
  @ApiConsumes('multipart/form-data', 'application/json')
  @ApiOperation({
    summary: 'Read a guest list — typed, CSV or XLSX — into guests and problems (NOT-3).',
    description: 'Nothing is stored; the file is parsed in memory and dropped.',
  })
  @ApiOkResponse({ description: 'The guests who would be invited, and each line’s problem.' })
  async preview(
    @CurrentUser() principal: Principal,
    @Param() params: RsvpEventParamDto,
    @Body() body: GuestImportTextDto,
    @UploadedFile() file: UploadedGuestFile | undefined,
  ): Promise<GuestImportPreview> {
    return translateRsvpError(async () => {
      if (file !== undefined) {
        return this.invitations.preview(principal.id, params.eventId, {
          kind: 'file',
          buffer: file.buffer,
        });
      }
      if (body.text === undefined) {
        throw new RsvpRejectedError('invalid', 'Type some addresses or choose a file.', {
          field: 'text',
        });
      }
      return this.invitations.preview(principal.id, params.eventId, {
        kind: 'text',
        text: body.text,
      });
    });
  }

  @Post('invitations')
  @HttpCode(HttpStatus.OK)
  @Requires('event.guest_import')
  @RequiresIdempotencyKey()
  @ApiOperation({ summary: 'Invite these people by email; each gets their own link (NOT-3).' })
  @ApiOkResponse({
    description: 'How many were sent, how many could not be, and why rows were refused.',
  })
  async invite(
    @CurrentUser() principal: Principal,
    @Param() params: RsvpEventParamDto,
    @Body() body: MeetupInvitationsDto,
  ): Promise<MeetupInvitationsResult> {
    const write = parse(MeetupInvitationsWriteSchema, body);
    return translateRsvpError(async () =>
      this.invitations.invite(principal.id, params.eventId, write.rows),
    );
  }

  /*
   * TASK-260: a going guest's invitations carry no `@Requires()` — the guest is
   * not the one who bought the guest import; the party's host allowed it, and
   * the service holds the party's cap per guest and every limit the hosts' have.
   */
  @Post('me/invitations')
  @HttpCode(HttpStatus.OK)
  @RequiresIdempotencyKey()
  @ApiOperation({
    summary: 'A going guest invites friends by email, when the party allows it (TASK-260).',
  })
  @ApiOkResponse({
    description: 'How many were sent, how many could not be, and why rows were refused.',
  })
  async inviteAsGuest(
    @CurrentUser() principal: Principal,
    @Param() params: RsvpEventParamDto,
    @Body() body: MeetupInvitationsDto,
  ): Promise<MeetupInvitationsResult> {
    const write = parse(MeetupInvitationsWriteSchema, body);
    return translateRsvpError(async () =>
      this.invitations.inviteAsGuest(principal.id, params.eventId, write.rows),
    );
  }

  @Post(':guestId/resend')
  @HttpCode(HttpStatus.OK)
  @Requires('event.guest_import')
  @ApiOperation({ summary: 'Send an emailed guest their invitation again (NOT-3).' })
  @ApiOkResponse({ description: '`sent` is false when the enqueue failed (SendError).' })
  async resend(
    @CurrentUser() principal: Principal,
    @Param() params: MeetupGuestParamDto,
  ): Promise<{ readonly sent: boolean }> {
    return translateRsvpError(async () =>
      this.invitations.resend(principal.id, params.eventId, params.guestId),
    );
  }

  @Post(':guestId/link')
  @HttpCode(HttpStatus.OK)
  @Requires('event.guest_import')
  @ApiOperation({ summary: 'The invitation link an emailed guest was sent, to copy (q1277).' })
  @ApiOkResponse({ description: 'The link.' })
  async link(
    @CurrentUser() principal: Principal,
    @Param() params: MeetupGuestParamDto,
  ): Promise<MeetupInviteLink> {
    return translateRsvpError(async () =>
      this.invitations.link(principal.id, params.eventId, params.guestId),
    );
  }

  @Post(':guestId/new-link')
  @HttpCode(HttpStatus.OK)
  @Requires('event.guest_import')
  @ApiOperation({ summary: 'Replace an emailed guest’s link; the old one stops working (q1277).' })
  @ApiOkResponse({ description: 'The new link.' })
  async newLink(
    @CurrentUser() principal: Principal,
    @Param() params: MeetupGuestParamDto,
  ): Promise<MeetupInviteLink> {
    return translateRsvpError(async () =>
      this.invitations.newLink(principal.id, params.eventId, params.guestId),
    );
  }
}
