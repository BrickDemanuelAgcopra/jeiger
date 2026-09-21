/**
 * Conversations, messages and the two WebSocket namespaces (`SOC-1`, `INB-1`,
 * PDD §5.1, §14; feature map §19, §24).
 *
 * PDD §5.1 splits messaging across two stores and this file is where the split
 * is written down: **`conversations` is PostgreSQL** — who is in it, what it is
 * about, whether a business thread is spam — and **`messages` and
 * `conversation_timeline` are Cassandra**, because a message is append-only
 * time series and an inbox ordering is a per-person view of it.
 *
 * Three decisions are worth reading before the code.
 *
 * **`CONVERSATION_KINDS` is closed and already contains two kinds nothing can
 * create.** `match` (P67) and `event` (P50) are catalogued now so the column's
 * `CHECK` does not need a migration when those prompts arrive, and
 * `CREATABLE_CONVERSATION_KINDS` is the smaller set `ConversationService`
 * accepts today. A kind that is catalogued but not creatable is visible in the
 * schema and refused at the boundary, which is a much better failure than a
 * `CHECK` violation from a module that was written against a stale enum.
 *
 * **A business thread's status is not a participant's archive.** Feature map
 * §24 asks for a "lead status" taxonomy the *business* drives —
 * `new → open → replied → archived | spam` — and §19 asks for "archive, mute,
 * leave", which each participant sets for themselves. They are different
 * columns on different tables for that reason: one business marking a thread
 * `archived` is a CRM state everyone on the team sees, and one person archiving
 * a group chat is not.
 *
 * **The WebSocket events are named here, not in `apps/api`.** PDD §14 gives the
 * namespaces and nothing else; a gateway that invented its event names would
 * make the client's listener list a matter of reading the server's source. The
 * payload schemas are the wire contract, exactly as the REST DTOs are.
 */

import { z } from 'zod';
import { CatalogLocaleSchema } from './content-catalogs.js';
// `derived-text.js` imports only `ai-candidates.js` and `primitives.js`, both
// leaves — the barrel's evaluation order is unchanged (PRD §12, P84c's note).
import { LEAD_SUMMARY_MAX } from './derived-text.js';
import { IdSchema, IsoDateTimeSchema } from './primitives.js';

/*
 * ---------------------------------------------------------------------------
 * Conversations
 * ---------------------------------------------------------------------------
 */

/**
 * What a conversation *is*, which decides who may be in it and what governs it.
 *
 * - `direct` — two people (§19 row 3, "1-to-1").
 * - `group` — three or more (§19 row 3, "group conversations").
 * - `member_organizer` — §19 row 3's "member↔organizer"; a member of a group
 *   talking to whoever runs it, so the participants change as the role does.
 * - `user_business` — §24's business inbox thread. The one kind that carries a
 *   `business_id`, and the only one with a status taxonomy.
 * - `match` — the dating chat (P67), opened by `modules/dating` through the
 *   `MATCH_CHATS` port when a match is created and governed by `DATE-4`'s
 *   first-move rules through `GATED_CONVERSATION_KINDS`. Not creatable over HTTP.
 * - `event` — P50's event chat. Catalogued, not creatable.
 */
export const CONVERSATION_KINDS = [
  'direct',
  'group',
  'member_organizer',
  'user_business',
  'match',
  'event',
] as const;
export const ConversationKindSchema = z.enum(CONVERSATION_KINDS);
export type ConversationKind = z.infer<typeof ConversationKindSchema>;

/**
 * The kinds a caller may open today.
 *
 * `match` and `event` belong to modules that do not exist; creating one from
 * here would produce a conversation with no rules attached to it — a dating
 * chat with no first-move timer is a way around `DATE-4`, not a head start on
 * it.
 */
export const CREATABLE_CONVERSATION_KINDS = [
  'direct',
  'group',
  'member_organizer',
  'user_business',
] as const;
export const CreatableConversationKindSchema = z.enum(CREATABLE_CONVERSATION_KINDS);

/**
 * The kinds whose every send needs the owning module's decision (P67 ·
 * `DATE-4`): a `match` chat is locked until the first-move rule, the timer,
 * Date Mode and the match's own status say otherwise. `modules/social` asks
 * `ConversationRulesRegistry` for these kinds and **refuses when nobody has
 * registered** — a locked kind with no lock would be the DATE-4 bypass the
 * "catalogued, not creatable" note above exists to prevent.
 */
export const GATED_CONVERSATION_KINDS = ['match'] as const satisfies readonly ConversationKind[];

/** Where a match chat is filed: `subject_type 'match'`, `subject_id` the match id. */
export const MATCH_CHAT_SUBJECT = 'match';
export type CreatableConversationKind = z.infer<typeof CreatableConversationKindSchema>;

/** The kind that carries a `business_id`, stated once so the `CHECK` and the service agree. */
export const BUSINESS_CONVERSATION_KIND = 'user_business' as const;

/**
 * Feature map §24's lead-status taxonomy, verbatim.
 *
 * `new` is what an unanswered inbound thread starts at; `replied` is set by the
 * *system* when someone on the business side answers, not by hand, so the
 * "unanswered leads" number on a dashboard means something. `spam` is terminal
 * in the sense that a thread in it is excluded from the inbox by default and
 * stops notifying — but it is reversible, because an anti-spam heuristic that
 * cannot be corrected is a way to lose customers.
 */
export const BUSINESS_THREAD_STATUSES = ['new', 'open', 'replied', 'archived', 'spam'] as const;
export const BusinessThreadStatusSchema = z.enum(BUSINESS_THREAD_STATUSES);
export type BusinessThreadStatus = z.infer<typeof BusinessThreadStatusSchema>;

/** The statuses a business may set by hand. `replied` is the system's to set. */
export const ASSIGNABLE_BUSINESS_THREAD_STATUSES = [
  'new',
  'open',
  'archived',
  'spam',
] as const satisfies readonly BusinessThreadStatus[];

/**
 * What a participant is to the conversation.
 *
 * `member` is everyone in a direct or group chat. `owner` is the account that
 * opened a group and may add or remove people. `business` marks the side of a
 * `user_business` thread that answers on the business's behalf — the row is per
 * *user*, because a team has several people and §24's inbox is shared.
 */
export const CONVERSATION_PARTICIPANT_ROLES = ['member', 'owner', 'business'] as const;
export const ConversationParticipantRoleSchema = z.enum(CONVERSATION_PARTICIPANT_ROLES);
export type ConversationParticipantRole = z.infer<typeof ConversationParticipantRoleSchema>;

/*
 * ---------------------------------------------------------------------------
 * Messages
 * ---------------------------------------------------------------------------
 */

/**
 * What one message carries.
 *
 * `text` and `media` are §19's own two ("media" in row 4); `system` is the line
 * a conversation writes about itself — "X left", "Y was added" — which has to
 * be a message so it appears in order, and must not be attributable to a person
 * who did not type it.
 *
 * P71 · `SOC-2` adds the four chat extras. Each carries a `payload` (below)
 * whose `type` is the kind, so a client renders a bubble from the payload and
 * never from a URL or a label it built itself:
 *
 * - `gif` — a GIF the **server** resolved by the provider's id; the client
 *   names an id and never a URL (`messaging.gif_provider`).
 * - `voice` — a voice note: one `audio` media item on this conversation,
 *   transcoded to AAC by `api-worker` before anyone can play it.
 * - `question` — the Question Game: a catalogue question (`question_game`,
 *   frozen into the payload in the sender's locale) or the sender's own.
 * - `verification_request` — P70's "ask match to verify", written into the
 *   match chat by the dating module on the asker's behalf. Never sendable
 *   over the message route: the rule (once per match and asker, the target
 *   unverified) is the dating module's.
 */
export const MESSAGE_KINDS = [
  'text',
  'media',
  'system',
  'gif',
  'voice',
  'question',
  'verification_request',
] as const;
export const MessageKindSchema = z.enum(MESSAGE_KINDS);
export type MessageKind = z.infer<typeof MessageKindSchema>;

/**
 * The kinds a person's message makes a *move* with (P71 · `DATE-4`): every
 * kind a sender typed or chose. `system` belongs to nobody and a
 * `verification_request` is written by the platform on the asker's behalf,
 * so neither ends a match's first-move timer.
 */
export const FIRST_MOVE_MESSAGE_KINDS = [
  'text',
  'media',
  'gif',
  'voice',
  'question',
] as const satisfies readonly MessageKind[];

export function isFirstMoveKind(kind: string): boolean {
  return (FIRST_MOVE_MESSAGE_KINDS as readonly string[]).includes(kind);
}

/** The GIF providers an adapter exists for; `none` answers unavailable. */
export const GIF_PROVIDERS = ['none', 'giphy'] as const;
export const GifProviderSchema = z.enum(GIF_PROVIDERS);
export type GifProvider = z.infer<typeof GifProviderSchema>;

/** GIPHY's four MPAA-style ratings (developers.giphy.com, Search endpoint). */
export const GIF_RATINGS = ['g', 'pg', 'pg-13', 'r'] as const;
export const GifRatingSchema = z.enum(GIF_RATINGS);
export type GifRating = z.infer<typeof GifRatingSchema>;

/** A provider's GIF id: what a client sends, never a URL. */
export const GifIdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9_-]+$/u, 'Expected a provider GIF id');

/** One GIF as JEIGER serves it — resolved by the server, https only. */
export const GifSchema = z
  .object({
    provider: GifProviderSchema.exclude(['none']),
    id: GifIdSchema,
    title: z.string().max(300),
    /** The animated image, for `<img>`. */
    url: z.url({ protocol: /^https$/u }),
    /** The same clip as MP4, lighter to play where a client can. */
    mp4Url: z.url({ protocol: /^https$/u }).nullable(),
    /** A still frame for a reduced-motion reader. */
    stillUrl: z.url({ protocol: /^https$/u }).nullable(),
    width: z.int().positive(),
    height: z.int().positive(),
  })
  .strict();
export type Gif = z.infer<typeof GifSchema>;

export const GifSearchResultSchema = z
  .object({ items: z.array(GifSchema), provider: GifProviderSchema })
  .strict();
export type GifSearchResult = z.infer<typeof GifSearchResultSchema>;

/** Where a Question Game question came from. */
export const QUESTION_SOURCES = ['catalog', 'custom'] as const;
export const QuestionSourceSchema = z.enum(QUESTION_SOURCES);

/**
 * A message's structured half (P71 · `SOC-2`), keyed by the message kind.
 * `text`, `media` and `system` carry none (`null`).
 */
export const MessagePayloadSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('gif'), gif: GifSchema }).strict(),
  z.object({ type: z.literal('voice'), mediaId: IdSchema }).strict(),
  z
    .object({
      type: z.literal('question'),
      source: QuestionSourceSchema,
      /** The catalogue key; `null` for the sender's own question. */
      key: z.string().max(80).nullable(),
      /** Frozen at send time, in the sender's locale for a catalogue question. */
      text: z.string().min(1).max(2_000),
    })
    .strict(),
  z.object({ type: z.literal('verification_request') }).strict(),
]);
export type MessagePayload = z.infer<typeof MessagePayloadSchema>;

/**
 * One message, as the API returns it.
 *
 * `id` is a Cassandra `timeuuid` rendered as a uuid string. It is generated
 * **server-side by Cassandra's `now()`**, so two API replicas with skewed
 * clocks still produce an ordering every reader agrees on and two messages in
 * the same millisecond cannot collide.
 */
export const MessageSchema = z
  .object({
    id: IdSchema,
    conversationId: IdSchema,
    senderId: IdSchema.nullable(),
    kind: MessageKindSchema,
    body: z.string(),
    /** Media ids, resolved through the `media` module; never URLs from a client. */
    attachmentIds: z.array(IdSchema),
    sentAt: IsoDateTimeSchema,
    editedAt: IsoDateTimeSchema.nullable(),
    deletedAt: IsoDateTimeSchema.nullable(),
    /** P71: the extra's structured half, or `null` for `text`, `media`, `system`. */
    payload: MessagePayloadSchema.nullable(),
  })
  .strict();
export type Message = z.infer<typeof MessageSchema>;

/**
 * What a participant has read, muted and archived.
 *
 * `unreadCount` is derived rather than stored: it is counted from the timeline
 * against `lastReadAt`, because a stored counter and a read cursor are two
 * facts that can disagree and the cursor is the one a client can prove.
 */
export const ConversationParticipantStateSchema = z
  .object({
    userId: IdSchema,
    role: ConversationParticipantRoleSchema,
    lastReadAt: IsoDateTimeSchema.nullable(),
    archivedAt: IsoDateTimeSchema.nullable(),
    mutedUntil: IsoDateTimeSchema.nullable(),
    leftAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type ConversationParticipantState = z.infer<typeof ConversationParticipantStateSchema>;

export const ConversationSchema = z
  .object({
    id: IdSchema,
    kind: ConversationKindSchema,
    businessId: IdSchema.nullable(),
    subjectType: z.string().max(32).nullable(),
    subjectId: IdSchema.nullable(),
    title: z.string().max(200).nullable(),
    status: BusinessThreadStatusSchema.nullable(),
    lastMessageAt: IsoDateTimeSchema.nullable(),
    messageCount: z.int().min(0),
    participants: z.array(ConversationParticipantStateSchema),
    unreadCount: z.int().min(0),
    /**
     * `AI-1`/P84b — the generated summary of the request that opened this
     * thread, for the business reading its inbox.
     *
     * **`null` for everybody else, and that is the rule rather than a
     * default.** `conversationFields` takes it as an *argument*: only
     * `GET /businesses/:businessId/inbox*`, behind
     * `permission.inbox.manage`, passes the column through, and the consumer's
     * own view of the same thread passes `null`. A summary is a machine's
     * précis of what somebody wrote, written for the person deciding whether
     * to quote — showing it back to its author would be telling them what a
     * model made of their words.
     *
     * `null` is also every thread that is not a service lead, every
     * deployment with `ai_lead_summaries` or `ai.enabled` off, and every lead
     * whose model call refused. The column survives the switch, so turning AI
     * back on brings the text back (`BusinessInboxService.summariesVisible`).
     */
    aiSummary: z.string().max(LEAD_SUMMARY_MAX).nullable(),
  })
  .strict();
export type Conversation = z.infer<typeof ConversationSchema>;

/*
 * ---------------------------------------------------------------------------
 * Request payloads
 * ---------------------------------------------------------------------------
 */

/**
 * Opening a conversation.
 *
 * `participantIds` never includes the caller — the server adds them — because a
 * payload that can name its own author is a payload that can name somebody
 * else's.
 */
export const CreateConversationInputSchema = z
  .object({
    kind: CreatableConversationKindSchema,
    participantIds: z.array(IdSchema).min(1).max(100),
    businessId: IdSchema.optional(),
    title: z.string().trim().min(1).max(200).optional(),
    /** The first message, so opening and saying something is one request. */
    body: z.string().trim().min(1).optional(),
    attachmentIds: z.array(IdSchema).max(20).optional(),
  })
  .strict();
export type CreateConversationInput = z.infer<typeof CreateConversationInputSchema>;

/**
 * What a client names when it sends a chat extra (P71 · `SOC-2`). Ids and
 * keys only: the GIF's URLs, the catalogue question's wording and the voice
 * note's media are all resolved by the server.
 *
 * A custom question's wording is bounded here by the schema ceiling; the
 * product rule is `messaging.question_max_length`, checked in the service.
 */
export const SendMessageExtraSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('gif'), gifId: GifIdSchema }).strict(),
  z.object({ type: z.literal('voice'), mediaId: IdSchema }).strict(),
  z
    .object({
      type: z.literal('question'),
      /** A `question_game` catalogue key … */
      key: z.string().min(1).max(80).optional(),
      /** … or the sender's own question. Exactly one of the two. */
      text: z.string().trim().min(1).max(2_000).optional(),
      /** The language a catalogue question is frozen in; the platform default when absent. */
      locale: CatalogLocaleSchema.optional(),
    })
    .strict()
    .refine(
      (input) => (input.key === undefined) !== (input.text === undefined),
      'A question is a catalogue key or your own text — exactly one.',
    ),
]);
export type SendMessageExtra = z.infer<typeof SendMessageExtraSchema>;

/**
 * Sending a message.
 *
 * The length ceiling is `messaging.max_message_length`, enforced in the
 * service: a schema here would pin at build time a number feature map §38 says
 * an administrator sets. What the schema does enforce is that *something* was
 * sent — an empty body with no attachment is not a message.
 */
export const SendMessageInputSchema = z
  .object({
    body: z.string().max(20_000).optional(),
    attachmentIds: z.array(IdSchema).max(20).optional(),
    /**
     * `PDD §14`: idempotency keys are required on payment and invitation
     * endpoints. A message is neither, but a client that retries a send after a
     * timeout would otherwise double-post, so this is the client's own dedupe
     * token — optional, and scoped to the conversation.
     */
    clientToken: z.string().trim().min(8).max(64).optional(),
    /** P71 · `SOC-2`: a GIF, a voice note or a Question Game question. */
    extra: SendMessageExtraSchema.optional(),
    /**
     * P71 · Review Before You Send: the sender saw the `review_warn` prompt and
     * sends anyway. It answers a warning only — never `require_edit` or `block`.
     */
    reviewAcknowledged: z.boolean().optional(),
  })
  .strict()
  .refine(
    (input) =>
      (input.body?.length ?? 0) > 0 ||
      (input.attachmentIds?.length ?? 0) > 0 ||
      input.extra !== undefined,
    'A message needs a body, an attachment or an extra.',
  )
  .refine(
    (input) => input.extra === undefined || (input.attachmentIds?.length ?? 0) === 0,
    'An extra carries its own content; send attachments in a message of their own.',
  );
export type SendMessageInput = z.infer<typeof SendMessageInputSchema>;

export const MarkReadInputSchema = z.object({ readAt: IsoDateTimeSchema.optional() }).strict();
export type MarkReadInput = z.infer<typeof MarkReadInputSchema>;

export const MuteConversationInputSchema = z
  .object({ until: IsoDateTimeSchema.nullable() })
  .strict();
export type MuteConversationInput = z.infer<typeof MuteConversationInputSchema>;

/*
 * ---------------------------------------------------------------------------
 * WebSocket contract (PDD §14)
 * ---------------------------------------------------------------------------
 */

/** The two namespaces PDD §14 names. Game traffic is Colyseus and is not here. */
export const WS_NAMESPACES = { chat: '/ws/chat', notifications: '/ws/notifications' } as const;

/**
 * Events a client sends on `/ws/chat`.
 *
 * Sending a *message* is deliberately not one of them: a message is a `POST`,
 * so it goes through the same validation pipe, the same entitlement check, the
 * same rate limiter and the same idempotency handling as every other mutation,
 * and the socket is how everyone hears about it. A socket that could write
 * would be a second, thinner write path to the same table.
 */
export const CHAT_CLIENT_EVENTS = {
  join: 'conversation:join',
  leave: 'conversation:leave',
  typing: 'conversation:typing',
} as const;

/** Events the server emits on `/ws/chat`. */
export const CHAT_SERVER_EVENTS = {
  message: 'message:new',
  messageUpdated: 'message:updated',
  typing: 'conversation:typing',
  read: 'conversation:read',
  /** Why a join or a subscription was refused, so a client can stop retrying. */
  error: 'error',
} as const;

/** Events the server emits on `/ws/notifications`. */
export const NOTIFICATION_SERVER_EVENTS = {
  inbox: 'inbox:new',
  unread: 'inbox:unread',
} as const;

export const ChatJoinPayloadSchema = z.object({ conversationId: IdSchema }).strict();
export type ChatJoinPayload = z.infer<typeof ChatJoinPayloadSchema>;

export const ChatTypingPayloadSchema = z
  .object({ conversationId: IdSchema, typing: z.boolean() })
  .strict();
export type ChatTypingPayload = z.infer<typeof ChatTypingPayloadSchema>;

/** What `conversation:typing` carries outbound — never the socket id. */
export const TypingEventSchema = z
  .object({ conversationId: IdSchema, userId: IdSchema, typing: z.boolean() })
  .strict();
export type TypingEvent = z.infer<typeof TypingEventSchema>;

export const ReadReceiptEventSchema = z
  .object({ conversationId: IdSchema, userId: IdSchema, readAt: IsoDateTimeSchema })
  .strict();
export type ReadReceiptEvent = z.infer<typeof ReadReceiptEventSchema>;

/**
 * Why the server refused something on the socket.
 *
 * A closed set, and a small one on purpose: it says whether the client should
 * stop (`forbidden`, `not_found`) or may try again (`rate_limited`), and never
 * why in a way that distinguishes "you are blocked" from "no such
 * conversation" — the socket keeps the same posture the REST surface does.
 */
export const WS_ERROR_CODES = ['unauthorized', 'forbidden', 'not_found', 'rate_limited'] as const;
export const WsErrorCodeSchema = z.enum(WS_ERROR_CODES);
export type WsErrorCode = z.infer<typeof WsErrorCodeSchema>;

export const WsErrorSchema = z
  .object({ code: WsErrorCodeSchema, event: z.string().max(64).optional() })
  .strict();
export type WsError = z.infer<typeof WsErrorSchema>;
