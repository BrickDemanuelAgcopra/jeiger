/**
 * The messaging surface — `SOC-1`, feature map §19 row 3.
 *
 * ## No `@Requires()` on any route, and this one is worth reading
 *
 * `FEATURE_KEYS` has exactly one messaging key, `dm.unlimited`, and it is a
 * **boolean that lifts a cap** rather than a gate that refuses. Putting
 * `@Requires('dm.unlimited')` on `POST /conversations/:id/messages` would
 * refuse every free account's first message — the opposite of what feature map
 * §29 sells. So the pipeline is consulted *inside* `MessageService`
 * (`EntitlementResolver.can(..., { consume: false })`, all six PDD §6 steps)
 * and its answer decides whether `messaging.free_dm_daily_limit` applies.
 *
 * A refused send therefore answers **429** with a `retryAfterSeconds` in the
 * envelope's `details`, not 403 with an upgrade path — which is the honest
 * status for "you have used today's allowance", and a client that wants to
 * render an upgrade prompt asks `GET /me/can?feature=dm.unlimited` like every
 * other gated capability.
 *
 * ## Every refusal about who may see a thread is a 404
 *
 * "You are not in it" and "it does not exist" are the same answer: the second
 * is what somebody removed from a group should see, and the first would confirm
 * the group exists. The one 403 is about *this* conversation's state — you have
 * left it, or a block now stands between the participants — and it names no
 * reason.
 *
 * The throttler's default bucket applies (300/minute). The real anti-spam
 * limits are the three Redis buckets in `SpamLimiterService`, because §19 asks
 * for limits per *account* and a throttler bucket is per address.
 */

import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  HttpException,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Req,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiTooManyRequestsResponse,
} from '@nestjs/swagger';
import {
  REVIEW_REFUSAL_CODES,
  SendMessageExtraSchema,
  type Message,
  type SendMessageExtra,
} from '@jeiger/contracts';

import { CurrentUser, type RequestWithPrincipal } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import {
  AddParticipantsDto,
  ArchiveDto,
  ConversationIdParamDto,
  ConversationListResponse,
  ConversationResponse,
  CreateConversationDto,
  InboxQueryDto,
  MarkReadDto,
  MessageListResponse,
  MessagePageQueryDto,
  MessageParamDto,
  MessageResponse,
  MuteDto,
  SendMessageDto,
} from '../dto/messaging.dto.js';
import { BusinessInboxService } from '../inbox/business-inbox.service.js';
import { resolveSocialContext } from '../social-context.js';
import {
  ConversationRejectedError,
  ConversationService,
  type ConversationView,
} from './conversation.service.js';
import { ChatExtraRejectedError } from './extras/chat-extras.service.js';
import { MessageRejectedError, MessageService } from './message.service.js';
import type { ConversationParticipantRow } from '../entities/conversation-participant.entity.js';
import type { ConversationRow } from '../entities/conversation.entity.js';

const DEFAULT_INBOX_LIMIT = 25;
const DEFAULT_MESSAGE_LIMIT = 50;

@ApiTags('conversations')
@ApiBearerAuth()
@Controller({ path: 'conversations', version: '1' })
export class ConversationsController {
  constructor(
    private readonly conversations: ConversationService,
    private readonly messages: MessageService,
    private readonly inbox: BusinessInboxService,
  ) {}

  /** `GET /conversations` — this account's inbox, newest activity first. */
  @Get()
  @ApiOperation({
    summary: 'This account’s conversations.',
    description:
      'Ordered by the Cassandra `conversation_timeline` and hydrated from PostgreSQL. `before` is a keyset cursor: the `lastMessageAt` of the last row of the previous page.',
  })
  @ApiOkResponse({ type: ConversationListResponse })
  async inboxList(
    @CurrentUser() principal: Principal,
    @Query() query: InboxQueryDto,
  ): Promise<ConversationListResponse> {
    const views = await this.conversations.inbox(
      principal.id,
      {
        limit: query.limit ?? DEFAULT_INBOX_LIMIT,
        before: query.before === undefined ? undefined : new Date(query.before),
      },
      { includeArchived: query.includeArchived === true },
    );
    return { items: views.map(toConversationResponse) };
  }

  /**
   * `POST /conversations` — open one, optionally with its first message.
   *
   * Opening a `direct` conversation that already exists returns the existing
   * thread rather than a second one, and costs no allowance.
   */
  @Post()
  @ApiOperation({ summary: 'Open a conversation.' })
  @ApiCreatedResponse({ type: ConversationResponse })
  @ApiNotFoundResponse({ description: 'A participant is not reachable by you.' })
  @ApiTooManyRequestsResponse({ description: 'Too many conversations opened recently.' })
  async open(
    @CurrentUser() principal: Principal,
    @Req() request: RequestWithPrincipal,
    @Body() body: CreateConversationDto,
  ): Promise<ConversationResponse> {
    const context = resolveSocialContext(request);

    return this.run(async () => {
      /*
       * §24's anti-spam heuristic needs the first message's body, which the
       * conversation service never sees — so the status is decided here and
       * handed over. Off by default, so this is `'new'` until an operator turns
       * it on.
       */
      const status =
        body.kind === 'user_business'
          ? await this.inbox.initialStatus(principal.id, body.body ?? '', context)
          : undefined;

      const conversation = await this.conversations.open(
        principal.id,
        {
          kind: body.kind,
          participantIds: body.participantIds,
          businessId: body.businessId,
          title: body.title,
          status,
        },
        context,
      );

      if (body.body !== undefined || (body.attachmentIds?.length ?? 0) > 0) {
        await this.messages.send(
          conversation.id,
          principal.id,
          { body: body.body, attachmentIds: body.attachmentIds },
          context,
        );
      }

      return toConversationResponse(await this.conversations.view(conversation.id, principal.id));
    });
  }

  /** `GET /conversations/:conversationId`. */
  @Get(':conversationId')
  @ApiOperation({ summary: 'One conversation, as this participant sees it.' })
  @ApiOkResponse({ type: ConversationResponse })
  @ApiNotFoundResponse({ description: 'No such conversation, or you are not in it.' })
  async view(
    @CurrentUser() principal: Principal,
    @Param() params: ConversationIdParamDto,
  ): Promise<ConversationResponse> {
    return this.run(async () =>
      toConversationResponse(await this.conversations.view(params.conversationId, principal.id)),
    );
  }

  /** `GET /conversations/:conversationId/messages` — a page, newest first. */
  @Get(':conversationId/messages')
  @ApiOperation({ summary: 'A page of a thread, newest first.' })
  @ApiOkResponse({ type: MessageListResponse })
  async page(
    @CurrentUser() principal: Principal,
    @Param() params: ConversationIdParamDto,
    @Query() query: MessagePageQueryDto,
  ): Promise<MessageListResponse> {
    return this.run(async () => ({
      items: (
        await this.messages.page(params.conversationId, principal.id, {
          limit: query.limit ?? DEFAULT_MESSAGE_LIMIT,
          before: query.before === undefined ? undefined : new Date(query.before),
        })
      ).map(toMessageResponse),
    }));
  }

  /** `POST /conversations/:conversationId/messages`. */
  @Post(':conversationId/messages')
  @ApiOperation({
    summary: 'Send a message.',
    description:
      'A `clientToken` makes the send idempotent for 24 hours: a retry after a timeout returns the first message rather than posting the sentence twice.',
  })
  @ApiCreatedResponse({ type: MessageResponse })
  @ApiTooManyRequestsResponse({
    description:
      'A rate bucket or the free daily allowance refused. `Retry-After` is present when the window is known.',
  })
  async send(
    @CurrentUser() principal: Principal,
    @Req() request: RequestWithPrincipal,
    @Param() params: ConversationIdParamDto,
    @Body() body: SendMessageDto,
  ): Promise<MessageResponse> {
    const context = resolveSocialContext(request);
    const extra = parseExtra(body.extra);
    if (extra !== undefined && (body.attachmentIds?.length ?? 0) > 0) {
      throw new BadRequestException(
        'An extra carries its own content; send attachments in a message of their own.',
      );
    }
    return this.run(async () =>
      toMessageResponse(
        await this.messages.send(
          params.conversationId,
          principal.id,
          {
            body: body.body,
            attachmentIds: body.attachmentIds,
            clientToken: body.clientToken,
            extra,
            reviewAcknowledged: body.reviewAcknowledged,
          },
          {
            ...context,
            ...(extra?.type === 'question' && extra.locale !== undefined
              ? { locale: extra.locale }
              : {}),
          },
        ),
      ),
    );
  }

  /** `DELETE /conversations/:conversationId/messages/:messageId` — delete your own. */
  @Delete(':conversationId/messages/:messageId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Delete one of your own messages.',
    description:
      'A tombstone, not a removal: a reader who already has the page has to see it disappear. Only the sender may — deleting somebody else’s words is moderation.',
  })
  @ApiNoContentResponse()
  async removeMessage(
    @CurrentUser() principal: Principal,
    @Param() params: MessageParamDto,
  ): Promise<void> {
    await this.run(async () =>
      this.messages.remove(params.conversationId, principal.id, params.messageId),
    );
  }

  /** `POST /conversations/:conversationId/read` — move the read cursor. */
  @Post(':conversationId/read')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Mark this conversation read.',
    description: 'Idempotent, and the cursor only ever moves forward.',
  })
  @ApiNoContentResponse()
  async markRead(
    @CurrentUser() principal: Principal,
    @Param() params: ConversationIdParamDto,
    @Body() body: MarkReadDto,
  ): Promise<void> {
    await this.run(async () =>
      this.conversations.markRead(
        params.conversationId,
        principal.id,
        body.readAt === undefined ? new Date() : new Date(body.readAt),
        body.messageId ?? null,
      ),
    );
  }

  /** `PATCH /conversations/:conversationId/archive`. */
  @Patch(':conversationId/archive')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Archive or unarchive, for this participant only.',
    description: 'A new message un-archives it — archiving says "I am done with this".',
  })
  @ApiNoContentResponse()
  async archive(
    @CurrentUser() principal: Principal,
    @Param() params: ConversationIdParamDto,
    @Body() body: ArchiveDto,
  ): Promise<void> {
    await this.run(async () =>
      this.conversations.setArchived(params.conversationId, principal.id, body.archived),
    );
  }

  /** `PATCH /conversations/:conversationId/mute`. */
  @Patch(':conversationId/mute')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Mute or unmute, for this participant only.',
    description: 'A new message does *not* clear a mute — that is exactly what it was about.',
  })
  @ApiNoContentResponse()
  async mute(
    @CurrentUser() principal: Principal,
    @Param() params: ConversationIdParamDto,
    @Body() body: MuteDto,
  ): Promise<void> {
    await this.run(async () =>
      this.conversations.setMuted(
        params.conversationId,
        principal.id,
        body.until === undefined || body.until === null ? null : new Date(body.until),
      ),
    );
  }

  /** `POST /conversations/:conversationId/participants` — owner only. */
  @Post(':conversationId/participants')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Add people to a group conversation.' })
  @ApiNoContentResponse()
  async addParticipants(
    @CurrentUser() principal: Principal,
    @Req() request: RequestWithPrincipal,
    @Param() params: ConversationIdParamDto,
    @Body() body: AddParticipantsDto,
  ): Promise<void> {
    const context = resolveSocialContext(request);
    await this.run(async () =>
      this.conversations.addParticipants(
        params.conversationId,
        principal.id,
        body.userIds,
        context,
      ),
    );
  }

  /** `DELETE /conversations/:conversationId/participants/me` — leave. */
  @Delete(':conversationId/participants/me')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Leave a conversation.',
    description:
      'A direct conversation is archived rather than left: leaving one would put the other person in a thread that can never be answered.',
  })
  @ApiNoContentResponse()
  async leave(
    @CurrentUser() principal: Principal,
    @Param() params: ConversationIdParamDto,
  ): Promise<void> {
    await this.run(async () => this.conversations.leave(params.conversationId, principal.id));
  }

  /**
   * Map the two services' refusals onto status codes, in one place.
   *
   * A rate-limit refusal is a **429 with `Retry-After`** rather than a 403,
   * because the caller may try again and the header says when — `Retry-After`
   * is seconds, so a sub-second window rounds up to 1 rather than to 0, which
   * would invite an immediate retry.
   */
  private async run<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof ConversationRejectedError) {
        switch (error.reason) {
          case 'not_found':
            throw new NotFoundException(error.message);
          case 'forbidden':
            throw new ForbiddenException(error.message);
          case 'too_many_participants':
            throw new BadRequestException(error.message);
          case 'rate_limited':
            throw tooManyRequests(error.message, error.retryAfterMs);
        }
      }
      if (error instanceof MessageRejectedError) {
        switch (error.reason) {
          case 'not_found':
            throw new NotFoundException(error.message);
          case 'forbidden':
          // `TS-2`'s "restrict messaging". A 403 rather than a 429: this is not
          // a limit that lapses on its own, it is an enforcement decision, and
          // a client that retried on a 429 would retry for ever.
          case 'restricted':
            throw new ForbiddenException(error.message);
          // P67 · `DATE-4`. A gated kind whose owner said no: the closed
          // reason travels so a client draws the right sentence, and a 403
          // rather than a 409 because nothing the sender does with this
          // request changes the answer — the other person, the clock or an
          // administrator does.
          case 'locked':
            throw new ForbiddenException({
              message: error.message,
              reason: 'locked',
              lock: error.lock ?? null,
            });
          case 'too_long':
          case 'too_many_attachments':
          case 'bad_attachment':
          case 'empty':
            throw new BadRequestException(error.message);
          case 'rate_limited':
            throw tooManyRequests(error.message, error.retryAfterMs);
          // P71 · Review Before You Send. 422: the request is well formed and
          // the *content* is what was refused. The closed code tells a client
          // whether acknowledging (`review_warn`) or editing can help.
          case 'review':
            throw new UnprocessableEntityException({
              message: error.message,
              reason: REVIEW_REFUSAL_CODES[error.review ?? 'block'],
            });
        }
      }
      if (error instanceof ChatExtraRejectedError) throw chatExtraHttpError(error);
      throw error;
    }
  }
}

/** The `extra` object, parsed against the contracts schema; `undefined` when absent. */
function parseExtra(raw: unknown): SendMessageExtra | undefined {
  if (raw === undefined) return undefined;
  const parsed = SendMessageExtraSchema.safeParse(raw);
  if (!parsed.success) {
    throw new BadRequestException({
      message: 'That extra is not well formed.',
      reason: 'invalid',
      fieldErrors: parsed.error.issues.map((issue) => ({
        field: ['extra', ...issue.path.map(String)].join('.'),
        code: issue.code,
        message: issue.message,
      })),
    });
  }
  return parsed.data;
}

/** A chat extra's refusal as a status: a flag is 403, a provider 503, the rest 400. */
export function chatExtraHttpError(error: ChatExtraRejectedError): HttpException {
  switch (error.reason) {
    case 'off':
      return new ForbiddenException({ message: error.message, reason: 'flag' });
    case 'unavailable':
      return new ServiceUnavailableException({ message: error.message, reason: 'unavailable' });
    case 'no_such_gif':
    case 'no_such_question':
    case 'bad_voice_note':
    case 'too_long':
      return new BadRequestException({ message: error.message, reason: error.reason });
  }
}

/**
 * A 429 that says when to come back.
 *
 * `retryAfterSeconds` goes in the **body**, under `details`, rather than in a
 * `Retry-After` header: the header is set by the throttler's own guard for its
 * own bucket, and a second source writing it from a controller would mean two
 * different numbers on the same response depending on which limit refused. The
 * envelope's `details` is where every other 4xx in this codebase puts the
 * machine-readable half of a refusal — `AllExceptionsFilter.detailsOf` lifts
 * any non-reserved key straight out of the payload.
 *
 * Rounded **up** and floored at one, so a sub-second window does not read as
 * zero and invite an immediate retry.
 */
function tooManyRequests(message: string, retryAfterMs?: number): HttpException {
  return new HttpException(
    {
      statusCode: HttpStatus.TOO_MANY_REQUESTS,
      message,
      ...(retryAfterMs === undefined
        ? {}
        : { retryAfterSeconds: Math.max(1, Math.ceil(retryAfterMs / 1000)) }),
    },
    HttpStatus.TOO_MANY_REQUESTS,
  );
}

function toConversationResponse(view: ConversationView): ConversationResponse {
  return {
    ...conversationFields(view.conversation),
    unreadCount: view.unreadCount,
    participants: view.participants.map(toParticipantResponse),
  };
}

/**
 * The shared half of a conversation's header.
 *
 * `aiSummary` is an **argument rather than a column read** (P84b). Two things
 * decide it and neither belongs in a projection function: the lead summary is
 * `INB-1`'s and lives in the *business* inbox, so the consumer's own view of
 * the thread passes `null` — a machine's reading of somebody's words shown
 * back to them is a different product from the one §24 describes; and where it
 * is rendered, it is rendered only while `ai.enabled` and `ai_lead_summaries`
 * are both on, because a paragraph a model wrote is exactly what an operator
 * who turns AI off means to stop seeing.
 */
export function conversationFields(
  row: ConversationRow,
  aiSummary: string | null = null,
): Omit<ConversationResponse, 'unreadCount' | 'participants'> {
  return {
    id: row.id,
    kind: row.kind,
    businessId: row.businessId,
    subjectType: row.subjectType,
    subjectId: row.subjectId,
    title: row.title,
    status: row.status,
    aiSummary,
    lastMessageAt: row.lastMessageAt?.toISOString() ?? null,
    messageCount: row.messageCount,
  };
}

function toParticipantResponse(row: ConversationParticipantRow): {
  userId: string;
  role: ConversationParticipantRow['role'];
  lastReadAt: string | null;
  archivedAt: string | null;
  mutedUntil: string | null;
  leftAt: string | null;
} {
  return {
    userId: row.userId,
    role: row.role,
    lastReadAt: row.lastReadAt?.toISOString() ?? null,
    archivedAt: row.archivedAt?.toISOString() ?? null,
    mutedUntil: row.mutedUntil?.toISOString() ?? null,
    leftAt: row.leftAt?.toISOString() ?? null,
  };
}

function toMessageResponse(message: Message): MessageResponse {
  return { ...message, attachmentIds: [...message.attachmentIds] };
}

/** The inbox controller renders the same thread header; nothing else escapes. */
