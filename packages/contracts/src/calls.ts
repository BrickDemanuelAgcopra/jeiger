/**
 * Voice and video calls (`SOC-3`; feature map §19 "Voice & video calls (no
 * number exchange), country availability, limits, abuse reporting, quality
 * monitoring", Consumer "Call", Super Admin "RTC provider, eligibility, geo
 * flags, analytics"; TASK-104a · ADR-155).
 *
 * ## What a call is here
 *
 * A **one-to-one** WebRTC session between the two people of a conversation.
 * Media flows peer to peer through a TURN relay; JEIGER carries only the
 * signalling (SDP offers and answers, ICE candidates) over `/ws/chat` and
 * hands each party short-lived relay credentials. Nothing is recorded and no
 * media touches the API.
 *
 * ## "No number exchange", and no address exchange either
 *
 * Nobody learns a phone number because a call is placed to a conversation,
 * never to a number. The second half is the IP address: a WebRTC offer
 * carries every network address the device can see. With `calls.relay_only`
 * (shipped `true`) clients use `iceTransportPolicy: 'relay'`, **and the server
 * strips every non-relay candidate** from what it relays
 * ({@link sanitizeCallSignal}), so a modified client still cannot learn the
 * other person's address — only the relay's.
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
 * Who issues relay credentials.
 *
 * - `none` — nobody: calls are unavailable (the shipped value; no credential).
 * - `turn` — a TURN server of the deployment's own speaking the TURN REST
 *   shared-secret scheme (coturn `use-auth-secret`); `TURN_SHARED_SECRET`,
 *   with its addresses in `calls.turn`.
 * - `cloudflare` — Cloudflare Realtime TURN; `CLOUDFLARE_TURN_KEY_ID` and
 *   `CLOUDFLARE_TURN_API_TOKEN`.
 * - `twilio` — Twilio Network Traversal Service, on the account the SMS
 *   adapter already uses.
 */
export const RTC_PROVIDERS = ['none', 'turn', 'cloudflare', 'twilio'] as const;
export const RtcProviderSchema = z.enum(RTC_PROVIDERS);
export type RtcProvider = z.infer<typeof RtcProviderSchema>;

/** A `turn:`/`turns:`/`stun:` URI — never `http(s)`, never a bare host. */
export const IceUrlSchema = z
  .string()
  .max(512)
  .regex(/^(turns?|stuns?):[^\s]+$/u, 'An ICE server address starts with turn:, turns: or stun:.');

/** Credential lifetimes, in seconds: one minute to the 24 h every vendor caps at. */
export const RTC_CREDENTIAL_TTL_MIN_SECONDS = 60;
export const RTC_CREDENTIAL_TTL_MAX_SECONDS = 86_400;

export const CallTurnSettingsSchema = z
  .object({
    /** The deployment's own TURN/STUN addresses, used by the `turn` provider only. */
    urls: z.array(IceUrlSchema).max(10),
    /** How long issued credentials live, for every provider. */
    ttlSeconds: z.int().min(RTC_CREDENTIAL_TTL_MIN_SECONDS).max(RTC_CREDENTIAL_TTL_MAX_SECONDS),
  })
  .strict();
export type CallTurnSettings = z.infer<typeof CallTurnSettingsSchema>;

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

/** One `RTCIceServer`, as both vendors and the browser spell it. */
export const IceServerSchema = z
  .object({
    urls: z.array(IceUrlSchema).min(1).max(10),
    username: z.string().max(512).optional(),
    credential: z.string().max(512).optional(),
  })
  .strict();
export type IceServer = z.infer<typeof IceServerSchema>;

/**
 * What a party needs to connect: the call and its relay credentials.
 *
 * Answered by start and accept only — never by a read — so credentials are
 * issued to somebody about to use them and to nobody else.
 */
export const CallSessionSchema = z
  .object({
    call: CallSchema,
    iceServers: z.array(IceServerSchema).min(1).max(10),
    /** `relay` while `calls.relay_only` holds — the client must not gather host candidates. */
    iceTransportPolicy: z.enum(['relay', 'all']),
    credentialsExpireAt: IsoDateTimeSchema,
  })
  .strict();
export type CallSession = z.infer<typeof CallSessionSchema>;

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
 * Signalling on `/ws/chat`
 * ---------------------------------------------------------------------------
 */

/** Events a client sends about a call. None of them changes a call's state — those are `POST`s. */
export const CALL_CLIENT_EVENTS = {
  join: 'call:join',
  leave: 'call:leave',
  signal: 'call:signal',
} as const;

/** Events the server emits about a call. */
export const CALL_SERVER_EVENTS = {
  /** To the callee's sockets: a call is ringing for them. */
  incoming: 'call:incoming',
  /** To both parties' sockets: the call moved (answered, ended). */
  updated: 'call:updated',
  /** From the other party, relayed. */
  signal: 'call:signal',
  /** The other party's socket left the call room (reconnecting, or gone). */
  peerLeft: 'call:peer_left',
} as const;

/** Ceilings on one signalling message. An SDP for one audio and one video track is a few KB. */
export const CALL_SDP_MAX_LENGTH = 16_384;
export const CALL_CANDIDATE_MAX_LENGTH = 1_024;

export const CallSignalSchema = z.discriminatedUnion('type', [
  z
    .object({ type: z.enum(['offer', 'answer']), sdp: z.string().min(1).max(CALL_SDP_MAX_LENGTH) })
    .strict(),
  z
    .object({
      type: z.literal('candidate'),
      /** An empty string is the end-of-candidates marker. */
      candidate: z.string().max(CALL_CANDIDATE_MAX_LENGTH),
      sdpMid: z.string().max(64).nullable(),
      sdpMLineIndex: z.int().min(0).max(64).nullable(),
    })
    .strict(),
]);
export type CallSignal = z.infer<typeof CallSignalSchema>;

export const CallJoinPayloadSchema = z.object({ callId: IdSchema }).strict();
export const CallSignalPayloadSchema = z
  .object({ callId: IdSchema, signal: CallSignalSchema })
  .strict();
export type CallSignalPayload = z.infer<typeof CallSignalPayloadSchema>;

/** What the other party receives. */
export interface CallSignalEvent {
  readonly callId: string;
  readonly fromUserId: string;
  readonly signal: CallSignal;
}

export interface CallPeerLeftEvent {
  readonly callId: string;
  readonly userId: string;
}

/** `a=candidate:… typ relay …` / `candidate:… typ relay …` — the candidate type token. */
function candidateType(line: string): string | null {
  const match = /\styp\s+([a-z]+)/u.exec(line);
  return match?.[1] ?? null;
}

const UNSPECIFIED_ADDRESS = { IP4: '0.0.0.0', IP6: '::' } as const;

/**
 * The server-side half of "no address exchange".
 *
 * With `relayOnly`:
 * - a trickled candidate that is not `typ relay` is **dropped** (`null`) —
 *   host, server-reflexive and peer-reflexive candidates all name one of the
 *   sender's own addresses; the end-of-candidates marker passes;
 * - an SDP keeps only its `typ relay` `a=candidate` lines, and its `c=` and
 *   `a=rtcp` connection addresses are replaced by the unspecified address —
 *   the default candidate an ICE agent writes there is one of the sender's
 *   addresses, and an ICE agent never connects to it (RFC 8839 §4.2.1).
 *
 * Without it, the signal passes unchanged. Line endings are preserved.
 */
export function sanitizeCallSignal(signal: CallSignal, relayOnly: boolean): CallSignal | null {
  if (!relayOnly) return signal;
  if (signal.type === 'candidate') {
    if (signal.candidate.trim().length === 0) return signal;
    return candidateType(signal.candidate) === 'relay' ? signal : null;
  }
  const lines = signal.sdp.split(/(?<=\n)/u);
  const kept = lines
    .filter((line) => !line.startsWith('a=candidate:') || candidateType(line) === 'relay')
    .map((line) =>
      line
        .replace(/^(c=IN )(IP4|IP6) \S+/u, (_m, head: string, family: 'IP4' | 'IP6') => {
          return `${head}${family} ${UNSPECIFIED_ADDRESS[family]}`;
        })
        .replace(/^(a=rtcp:\d+ IN )(IP4|IP6) \S+/u, (_m, head: string, family: 'IP4' | 'IP6') => {
          return `${head}${family} ${UNSPECIFIED_ADDRESS[family]}`;
        }),
    );
  return { type: signal.type, sdp: kept.join('') };
}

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
        /** Whether the chosen provider's secret (and, for `turn`, its addresses) is deployed. */
        configured: z.boolean(),
        ttlSeconds: z.int(),
        turnUrls: z.array(IceUrlSchema),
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
