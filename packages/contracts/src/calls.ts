/**
 * Voice and video calls (`SOC-3`; feature map §19 "Voice & video calls (no
 * number exchange), country availability, limits, abuse reporting, quality
 * monitoring", Consumer "Call", Super Admin "RTC provider, eligibility, geo
 * flags, analytics"; TASK-104a · ADR-155, ADR-156).
 *
 * ## What a call is here
 *
 * A **one-to-one** call between the two people of a conversation, carried by
 * the deployment's own **Jitsi Meet** (ADR-156). JEIGER owns the call — who
 * may ring whom, ringing, answering, hanging up, the limits, the record — and
 * hands each party a short-lived Jitsi token for one room; Jitsi carries the
 * media. Nothing is recorded and no media touches the API.
 *
 * ## "No number exchange", and no address exchange either
 *
 * Nobody learns a phone number because a call is placed to a conversation,
 * never to a number. The second half is the IP address: Jitsi switches a
 * two-person meeting to peer-to-peer by default, which would hand each side
 * the other's addresses. With `calls.relay_only` (shipped `true`) every call
 * stays on the videobridge: the deployment's `config.js` turns P2P off and the
 * session's URL repeats it ({@link jitsiRoomUrl}).
 *
 * ## The machine
 *
 * `ringing → active → ended`, with the reason on the ended row. A call that
 * finds its callee already in a call is created `ended` with `busy`. A lapsed
 * ring or an expired duration is settled by whoever touches the row first —
 * the delayed job or a party's request — through the same table
 * ({@link callTransition}).
 */

import { z } from 'zod';

import { ConversationKindSchema } from './messaging.js';
import { CountryCodeSchema, IdSchema, IsoDateTimeSchema } from './primitives.js';

/*
 * ---------------------------------------------------------------------------
 * Vocabulary
 * ---------------------------------------------------------------------------
 */

export const CALL_MEDIA = ['audio', 'video'] as const;
export const CallMediaSchema = z.enum(CALL_MEDIA);
export type CallMedia = z.infer<typeof CallMediaSchema>;

export const CALL_STATUSES = ['ringing', 'active', 'ended'] as const;
export const CallStatusSchema = z.enum(CALL_STATUSES);
export type CallStatus = z.infer<typeof CallStatusSchema>;

/**
 * Why an ended call ended.
 *
 * - `hung_up` — either party ended an active call.
 * - `declined` — the callee said no while it rang.
 * - `missed` — nobody answered within `calls.limits.ringTimeoutSeconds`.
 * - `cancelled` — the caller gave up while it rang.
 * - `busy` — the callee was already in a call; the row is born ended.
 * - `limit` — the call reached `calls.limits.maxDurationMinutes`.
 * - `failed` — a party's client could not connect or lost the connection.
 * - `reported` — a party reported the call, which ends it.
 */
export const CALL_END_REASONS = [
  'hung_up',
  'declined',
  'missed',
  'cancelled',
  'busy',
  'limit',
  'failed',
  'reported',
] as const;
export const CallEndReasonSchema = z.enum(CALL_END_REASONS);
export type CallEndReason = z.infer<typeof CallEndReasonSchema>;

/** Who is acting on a call. `system` is the delayed job or a settle-on-touch. */
export type CallActor = 'caller' | 'callee' | 'system';

/** Every act the machine knows. */
export const CALL_ACTS = [
  'accept',
  'decline',
  'end',
  'fail',
  'report',
  'ring_timeout',
  'duration_limit',
] as const;
export type CallAct = (typeof CALL_ACTS)[number];

/*
 * ---------------------------------------------------------------------------
 * Limits and provider settings (config rows)
 * ---------------------------------------------------------------------------
 */

/** Ceilings on what a `calls.limits` row may say. */
export const CALL_RING_TIMEOUT_CEILING_SECONDS = 120;
export const CALL_MAX_DURATION_CEILING_MINUTES = 240;

export const CallLimitsSchema = z
  .object({
    /** How long a call rings before it is `missed`. */
    ringTimeoutSeconds: z.int().min(10).max(CALL_RING_TIMEOUT_CEILING_SECONDS),
    /** How long an answered call may last before it ends with `limit`. */
    maxDurationMinutes: z.int().min(1).max(CALL_MAX_DURATION_CEILING_MINUTES),
    /** Calls one account may *place* per UTC day; `null` is no daily ceiling. */
    perDay: z.int().min(1).max(1_000).nullable(),
    /** Whether video may be used at all; `false` leaves voice. */
    video: z.boolean(),
  })
  .strict();
export type CallLimits = z.infer<typeof CallLimitsSchema>;

/**
 * Who carries calls.
 *
 * - `none` — nobody: calls are unavailable (the shipped value).
 * - `jitsi` — the deployment's own Jitsi Meet with Prosody token auth: rooms
 *   live on `calls.jitsi.domain`, tokens are HS256 signed with
 *   `JITSI_APP_SECRET` under `calls.jitsi.appId` (ADR-156).
 */
export const RTC_PROVIDERS = ['none', 'jitsi'] as const;
export const RtcProviderSchema = z.enum(RTC_PROVIDERS);
export type RtcProvider = z.infer<typeof RtcProviderSchema>;

/** A bare lowercase hostname — `meet.example.org` — never a scheme, a path or a port. */
export const JitsiDomainSchema = z
  .string()
  .max(253)
  .regex(
    /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/u,
    'A Jitsi domain is a lowercase hostname such as meet.example.org.',
  );

export const CallJitsiSettingsSchema = z
  .object({
    /** Where the deployment's Jitsi Meet answers; `null` until it is deployed. */
    domain: JitsiDomainSchema.nullable(),
    /** Prosody's `app_id` — the tokens' `iss`. Not secret; the secret is `JITSI_APP_SECRET`. */
    appId: z
      .string()
      .regex(/^[A-Za-z0-9_.-]{1,64}$/u)
      .nullable(),
    /** The tokens' `aud`, one of Prosody's accepted audiences. */
    audience: z.string().regex(/^[A-Za-z0-9_.*-]{1,64}$/u),
  })
  .strict();
export type CallJitsiSettings = z.infer<typeof CallJitsiSettingsSchema>;

/** The conversation kinds a call may be placed in (`calls.conversation_kinds`). */
export const CallConversationKindsSchema = z.array(ConversationKindSchema).max(6);

/*
 * ---------------------------------------------------------------------------
 * Wire shapes
 * ---------------------------------------------------------------------------
 */

export const CallSchema = z
  .object({
    id: IdSchema,
    conversationId: IdSchema,
    /** `null` once that person's account has been erased. */
    callerId: IdSchema.nullable(),
    calleeId: IdSchema.nullable(),
    media: CallMediaSchema,
    status: CallStatusSchema,
    endReason: CallEndReasonSchema.nullable(),
    startedAt: IsoDateTimeSchema,
    ringExpiresAt: IsoDateTimeSchema,
    answeredAt: IsoDateTimeSchema.nullable(),
    /** When an answered call will end with `limit`; `null` before it is answered. */
    endsBy: IsoDateTimeSchema.nullable(),
    endedAt: IsoDateTimeSchema.nullable(),
    /** Seconds between answer and end; `null` for a call never answered or still live. */
    durationSeconds: z.int().min(0).nullable(),
  })
  .strict();
export type Call = z.infer<typeof CallSchema>;

export const CallPageSchema = z
  .object({
    items: z.array(CallSchema),
    nextCursor: z.string().nullable(),
  })
  .strict();
export type CallPage = z.infer<typeof CallPageSchema>;

export const StartCallBodySchema = z.object({ media: CallMediaSchema }).strict();
export type StartCallBody = z.infer<typeof StartCallBodySchema>;

/** Everything a client needs to join the call's Jitsi room. */
export const JitsiSessionSchema = z
  .object({
    domain: JitsiDomainSchema,
    /** `jeiger-<call id>` — the only room the token admits. */
    roomName: z.string().regex(/^jeiger-[0-9a-f-]{36}$/u),
    /** The HS256 token Prosody verifies, valid for this room only. */
    jwt: z.string().min(1).max(4_096),
    /** The room's address with the token and the call's configuration, ready to open. */
    url: z.url(),
    /** `false` while `calls.relay_only` holds — the client must stay on the videobridge. */
    p2p: z.boolean(),
    /** A voice call joins audio only. */
    startAudioOnly: z.boolean(),
  })
  .strict();
export type JitsiSession = z.infer<typeof JitsiSessionSchema>;

/**
 * What a party needs to connect: the call and its Jitsi room.
 *
 * Answered by start and accept only — never by a read — so a token is issued
 * to somebody about to use it and to nobody else, which is also why a second
 * device cannot join: its accept is refused `not_ringing`.
 */
export const CallSessionSchema = z
  .object({
    call: CallSchema,
    jitsi: JitsiSessionSchema,
    credentialsExpireAt: IsoDateTimeSchema,
  })
  .strict();
export type CallSession = z.infer<typeof CallSessionSchema>;

/** The room a call's two parties meet in. */
export function jitsiRoomName(callId: string): string {
  return `jeiger-${callId}`;
}

/**
 * The room's address: the token as the `jwt` parameter (how Jitsi Meet's web
 * client takes it) and the call's configuration in the fragment, Jitsi's
 * `#config.<key>=<value>` overrides — P2P off while relay-only holds, audio
 * only for a voice call, and no pre-join screen (the call was already
 * answered in JEIGER).
 */
export function jitsiRoomUrl(input: {
  readonly domain: string;
  readonly roomName: string;
  readonly jwt: string;
  readonly p2p: boolean;
  readonly startAudioOnly: boolean;
}): string {
  const url = new URL(`https://${input.domain}/${encodeURIComponent(input.roomName)}`);
  url.searchParams.set('jwt', input.jwt);
  url.hash = [
    `config.p2p.enabled=${String(input.p2p)}`,
    `config.startAudioOnly=${String(input.startAudioOnly)}`,
    'config.prejoinConfig.enabled=false',
  ].join('&');
  return url.toString();
}

/** Why calling is unavailable to this caller, here, right now. */
export const CALL_UNAVAILABLE_REASONS = ['flag', 'rtc_unavailable'] as const;

export const CallAvailabilitySchema = z
  .object({
    available: z.boolean(),
    reason: z.enum(CALL_UNAVAILABLE_REASONS).nullable(),
    video: z.boolean(),
    limits: z
      .object({
        ringTimeoutSeconds: z.int(),
        maxDurationMinutes: z.int(),
        perDay: z.int().nullable(),
        usedToday: z.int().min(0),
      })
      .strict(),
  })
  .strict();
export type CallAvailability = z.infer<typeof CallAvailabilitySchema>;

/** How a client ends a call. `failed` is a connection that never came up or dropped. */
export const EndCallBodySchema = z
  .object({ reason: z.enum(['hung_up', 'failed']).optional() })
  .strict();
export type EndCallBody = z.infer<typeof EndCallBodySchema>;

/**
 * A party's own measurement of the call, from `RTCPeerConnection.getStats()`
 * at hang-up (feature map §19 "quality monitoring"). Every figure is optional
 * because browsers and phones report different subsets; each is bounded so a
 * forged report cannot skew an aggregate by orders of magnitude.
 */
export const CallQualityBodySchema = z
  .object({
    rttMs: z.int().min(0).max(60_000).nullable().optional(),
    jitterMs: z.int().min(0).max(60_000).nullable().optional(),
    packetLossPct: z.number().min(0).max(100).nullable().optional(),
    bitrateKbps: z.int().min(0).max(100_000).nullable().optional(),
    /** Milliseconds from accept to the first connected state. */
    setupMs: z.int().min(0).max(120_000).nullable().optional(),
    /** Whether the selected candidate pair went through the relay. */
    relayed: z.boolean().nullable().optional(),
  })
  .strict();
export type CallQualityBody = z.infer<typeof CallQualityBodySchema>;

/*
 * ---------------------------------------------------------------------------
 * Call control on `/ws/chat`
 * ---------------------------------------------------------------------------
 */

/** Events the server emits about a call on `/ws/chat`. A client sends none: every change is a `POST`. */
export const CALL_SERVER_EVENTS = {
  /** To the callee's sockets: a call is ringing for them. */
  incoming: 'call:incoming',
  /** To both parties' sockets: the call moved (answered, ended). */
  updated: 'call:updated',
} as const;

/*
 * ---------------------------------------------------------------------------
 * The machine
 * ---------------------------------------------------------------------------
 */

/** The parts of a call the machine reads. */
export interface CallMachineState {
  readonly status: CallStatus;
  readonly ringExpiresAt: Date;
  /** `answeredAt + maxDurationMinutes`; `null` while ringing. */
  readonly endsBy: Date | null;
}

export type CallTransition =
  | { readonly ok: true; readonly status: 'active' }
  | { readonly ok: true; readonly status: 'ended'; readonly endReason: CallEndReason }
  /** Nothing moves, and that is not a refusal (a report on an ended call). */
  | { readonly ok: true; readonly status: 'unchanged' }
  | {
      readonly ok: false;
      readonly refusal: 'call_ended' | 'not_ringing' | 'not_active' | 'wrong_party' | 'not_due';
    };

const ended = (endReason: CallEndReason): CallTransition => ({
  ok: true,
  status: 'ended',
  endReason,
});
const refuse = (refusal: Extract<CallTransition, { ok: false }>['refusal']): CallTransition => ({
  ok: false,
  refusal,
});

/**
 * Whether `act` by `actor` may move a call, and to what.
 *
 * Callers settle a lapse first ({@link lapsedAct}): `accept` on a ring that
 * has run out is refused here as `not_ringing` only because the settle has
 * already ended it — the table itself does not read the clock except for the
 * two timer acts, which refuse `not_due` before their instant.
 */
export function callTransition(
  state: CallMachineState,
  act: CallAct,
  actor: CallActor,
  now: Date,
): CallTransition {
  if (state.status === 'ended') {
    // A report after the fact is still a report; the call has nothing left to end.
    return act === 'report' && actor !== 'system'
      ? { ok: true, status: 'unchanged' }
      : refuse('call_ended');
  }

  switch (act) {
    case 'accept':
      if (actor !== 'callee') return refuse('wrong_party');
      return state.status === 'ringing' ? { ok: true, status: 'active' } : refuse('not_ringing');
    case 'decline':
      if (actor !== 'callee') return refuse('wrong_party');
      return state.status === 'ringing' ? ended('declined') : refuse('not_ringing');
    case 'end':
      if (actor === 'system') return refuse('wrong_party');
      if (state.status === 'active') return ended('hung_up');
      return ended(actor === 'caller' ? 'cancelled' : 'declined');
    case 'fail':
      if (actor === 'system') return refuse('wrong_party');
      return state.status === 'active' ? ended('failed') : refuse('not_active');
    case 'report':
      if (actor === 'system') return refuse('wrong_party');
      return ended('reported');
    case 'ring_timeout':
      if (actor !== 'system') return refuse('wrong_party');
      if (state.status !== 'ringing') return refuse('not_ringing');
      return now >= state.ringExpiresAt ? ended('missed') : refuse('not_due');
    case 'duration_limit':
      if (actor !== 'system') return refuse('wrong_party');
      if (state.status !== 'active') return refuse('not_active');
      return state.endsBy !== null && now >= state.endsBy ? ended('limit') : refuse('not_due');
  }
}

/** The timer act that is already due on this call, if any — what a settle-on-touch applies. */
export function lapsedAct(
  state: CallMachineState,
  now: Date,
): 'ring_timeout' | 'duration_limit' | null {
  if (state.status === 'ringing' && now >= state.ringExpiresAt) return 'ring_timeout';
  if (state.status === 'active' && state.endsBy !== null && now >= state.endsBy)
    return 'duration_limit';
  return null;
}

/*
 * ---------------------------------------------------------------------------
 * The Super Admin's reads (TASK-104c draws them)
 * ---------------------------------------------------------------------------
 */

export const CallRulesSchema = z
  .object({
    limits: CallLimitsSchema,
    relayOnly: z.boolean(),
    requireReply: z.boolean(),
    conversationKinds: CallConversationKindsSchema,
    provider: z
      .object({
        name: RtcProviderSchema,
        /** Whether the domain, the app id and `JITSI_APP_SECRET` are all present. */
        configured: z.boolean(),
        domain: JitsiDomainSchema.nullable(),
        appId: z.string().nullable(),
        audience: z.string(),
      })
      .strict(),
  })
  .strict();
export type CallRules = z.infer<typeof CallRulesSchema>;

/** A percentile pair; `null` when nothing was measured. */
export const PercentilesSchema = z.object({ p50: z.number(), p95: z.number() }).strict().nullable();

export const CallStatsSchema = z
  .object({
    days: z.int().min(1),
    since: IsoDateTimeSchema,
    total: z.int().min(0),
    live: z.int().min(0),
    byEndReason: z.array(z.object({ endReason: CallEndReasonSchema, count: z.int() }).strict()),
    byMedia: z.array(z.object({ media: CallMediaSchema, count: z.int() }).strict()),
    /** The caller's country at start; `null` when the edge sent none. */
    byCountry: z.array(
      z.object({ country: CountryCodeSchema.nullable(), count: z.int() }).strict(),
    ),
    /** Answered ÷ placed, excluding `busy`; `null` when nothing was placed. */
    answerRate: z.number().min(0).max(1).nullable(),
    medianDurationSeconds: z.number().nullable(),
    quality: z
      .object({
        reports: z.int().min(0),
        rttMs: PercentilesSchema,
        jitterMs: PercentilesSchema,
        packetLossPct: PercentilesSchema,
        /** Share of reports whose selected pair was relayed; `null` when none said. */
        relayedShare: z.number().min(0).max(1).nullable(),
      })
      .strict(),
  })
  .strict();
export type CallStats = z.infer<typeof CallStatsSchema>;

/** One call as Trust & Safety reads it for a `call` case: facts only, never content. */
export const AdminCallSchema = CallSchema.extend({
  provider: RtcProviderSchema,
  callerCountry: CountryCodeSchema.nullable(),
  quality: z.array(
    z
      .object({
        userId: IdSchema.nullable(),
        rttMs: z.int().nullable(),
        jitterMs: z.int().nullable(),
        packetLossPct: z.number().nullable(),
        bitrateKbps: z.int().nullable(),
        setupMs: z.int().nullable(),
        relayed: z.boolean().nullable(),
        reportedAt: IsoDateTimeSchema,
      })
      .strict(),
  ),
}).strict();
export type AdminCall = z.infer<typeof AdminCallSchema>;
