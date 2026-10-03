/**
 * Voice and video calls (`SOC-3`; feature map §19; TASK-104a · ADR-155, ADR-156).
 *
 * ## Who may call whom
 *
 * A call is placed **to a conversation**, never to a number — which is the
 * first half of "no number exchange" (keeping every call on the Jitsi
 * videobridge is the second; see `jitsiRoomUrl`). Starting one asks, in this
 * order, and refuses at the
 * first no:
 *
 * 1. `calls` is on for this caller **in the country the request came from**
 *    — the geo availability §19 lists as "geo flags". There is no feature key:
 *    §29 sells no calls tier, so the flag is asked here (P82b's rule) and the
 *    routes are waived `universal` in the requires sweep.
 * 2. The caller is in the conversation (else 404 — `requireParticipant`).
 * 3. The thread is a callable kind (`calls.conversation_kinds`) with exactly
 *    two people in it.
 * 4. Trust & Safety has not restricted the caller's messaging, no block stands
 *    between them, and a kind another module governs (a match) lets the caller
 *    write — a call is a louder message and must not bypass what a message may
 *    not do.
 * 5. Video is allowed here, the callee has written in the thread
 *    (`calls.require_reply`), and today's `calls.limits.perDay` is not spent.
 * 6. Jitsi is configured and a room token is signed — **before** any row
 *    exists, so an unconfigured provider costs nothing (P70's rule). The call
 *    id is minted here for that reason: it names the room the token admits.
 *
 * Accepting asks the flag again for the **callee's** country: each party is
 * judged where they are.
 *
 * ## One live call per person
 *
 * Both people's advisory locks are held across "is either already in a
 * call?" and the insert. A caller already in one is refused `busy`; a callee
 * already in one gets a row born `ended`/`busy`, which is what tells the
 * caller "busy" and leaves the callee a trace of who tried.
 *
 * ## Timers, settled twice
 *
 * A ring that nobody answers and a call that reaches its cap are ended by a
 * delayed job on the `calls` queue (api-worker) **and** by whoever touches
 * the row first after its instant — the same machine move either way
 * (`lapsedAct`), under the row lock, so the second is a no-op. A decision made
 * after settling a lapse is returned and raised outside the transaction, so
 * the settlement commits (P58).
 *
 * ## What happens after a move
 *
 * `call.updated` is published after commit. That event is the only thing that
 * reaches sockets (`CallSocketRelay`), whichever process made the move.
 */

import { randomUUID } from 'node:crypto';

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  CallSchema,
  callTransition,
  lapsedAct,
  type Call,
  type CallAct,
  type CallActor,
  type CallAvailability,
  type CallEndReason,
  type CallMedia,
  type CallPage,
  type CallQualityBody,
  type CallSession,
} from '@jeiger/contracts';
import type { EntityManager } from 'typeorm';

import { QueueService } from '../../../infra/queue/queue.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { FlagsService } from '../../flags/flags.service.js';
import type { Principal } from '../../identity/identity.types.js';
import { RESTRICTIONS, type RestrictionsPort } from '../../trust/enforcement/restriction.port.js';
import {
  TRUST_REPORTS,
  TrustReportRefusedError,
  type TrustReportsPort,
} from '../../trust/reports/trust-reports.port.js';
import { SOCIAL_GRAPH, type SocialGraph } from '../blocks/social-graph.port.js';
import type { CallRow } from '../entities/call.entity.js';
import type { ConversationRow } from '../entities/conversation.entity.js';
import { ConversationRulesRegistry } from '../messaging/conversation-rules.registry.js';
import { ConversationService } from '../messaging/conversation.service.js';
import { MessageStore } from '../messaging/message.store.js';
import type { ResolvedSocialContext } from '../social-context.js';
import { SocialEvents } from '../social.events.js';
import { CallRejectedError, callNotFound, callsOff } from './call-errors.js';
import { CallStore, type CallCursor } from './call.store.js';
import {
  JitsiTokenService,
  RtcUnavailableError,
  type IssuedJitsiSession,
} from './jitsi-provider.js';

export const CALLS_QUEUE = 'calls' as const;
export const RING_TIMEOUT_JOB = 'ring-timeout';
export const DURATION_LIMIT_JOB = 'duration-limit';

export interface CallTimerJob {
  readonly callId: string;
}

/** How far back `require_reply` looks: the thread's newest messages. */
export const REQUIRE_REPLY_SCAN = 200;

export const CALL_HISTORY_DEFAULT_LIMIT = 20;
export const CALL_HISTORY_MAX_LIMIT = 50;

/** A clock a test can pin. */
export const CALL_CLOCK = Symbol.for('jeiger:social:call-clock');
export type CallClock = () => Date;

/** What one locked act decided — raised, if a refusal, after the transaction commits. */
type ActOutcome =
  | { readonly kind: 'moved'; readonly call: CallRow; readonly settled: CallRow[] }
  | { readonly kind: 'unchanged'; readonly call: CallRow; readonly settled: CallRow[] }
  | { readonly kind: 'refused'; readonly error: CallRejectedError; readonly settled: CallRow[] };

@Injectable()
export class CallService {
  private readonly logger = new Logger(CallService.name);
  private readonly clock: CallClock;

  constructor(
    private readonly store: CallStore,
    private readonly conversations: ConversationService,
    private readonly messages: MessageStore,
    private readonly gates: ConversationRulesRegistry,
    @Inject(SOCIAL_GRAPH) private readonly graph: SocialGraph,
    @Inject(RESTRICTIONS) private readonly restrictions: RestrictionsPort,
    private readonly flags: FlagsService,
    private readonly config: ConfigStore,
    private readonly jitsi: JitsiTokenService,
    private readonly events: SocialEvents,
    private readonly queues: QueueService,
    @Optional() @Inject(TRUST_REPORTS) private readonly reports: TrustReportsPort | null = null,
    @Optional() @Inject(CALL_CLOCK) clock?: CallClock,
  ) {
    this.clock = clock ?? (() => new Date());
  }

  /* ------------------------------------------------------------- placing */

  async start(
    principal: Principal,
    conversationId: string,
    media: CallMedia,
    context: ResolvedSocialContext,
  ): Promise<CallSession> {
    if (!(await this.callsOn(principal.id, context))) throw callsOff();

    const conversation = await this.conversationOf(conversationId, principal.id);
    const calleeId = await this.otherPartyOf(conversation, principal.id);

    if (await this.restrictions.isRestricted(principal.id, 'messaging')) {
      throw new CallRejectedError('restricted', 'Calling is unavailable on this account.');
    }
    if (await this.graph.isBlockedEitherWay(principal.id, calleeId)) {
      throw new CallRejectedError('blocked', 'You cannot call this person.');
    }
    const now = this.clock();
    if (this.gates.isGated(conversation.kind)) {
      const decision = await this.gates.maySend(conversation, principal.id, now);
      if (!decision.allowed) {
        throw new CallRejectedError('locked', 'You cannot call in this conversation yet.', {
          lock: decision.reason,
        });
      }
    }

    const limits = await this.config.get('calls.limits', context.config);
    if (media === 'video' && !limits.video) {
      throw new CallRejectedError('video_off', 'Video calls are not available here.');
    }
    if (
      (await this.config.get('calls.require_reply', {})) &&
      !(await this.hasWritten(conversation, calleeId))
    ) {
      throw new CallRejectedError(
        'no_reply',
        'You can call once they have written to you in this conversation.',
      );
    }
    if (limits.perDay !== null) {
      const dayStart = utcDayStart(now);
      if ((await this.store.placedSince(principal.id, dayStart)) >= limits.perDay) {
        throw new CallRejectedError('quota', 'You have placed all of today’s calls.', {
          resetsAt: new Date(dayStart.getTime() + 86_400_000).toISOString(),
        });
      }
    }

    const ringExpiresAt = new Date(now.getTime() + limits.ringTimeoutSeconds * 1000);
    const callId = randomUUID();
    // Long enough to rejoin for the whole call, were it answered at the last ring.
    const credentials = await this.credentialsFor({
      callId,
      userId: principal.id,
      media,
      until: new Date(ringExpiresAt.getTime() + limits.maxDurationMinutes * 60_000),
    });

    const outcome = await this.store.transaction(async (manager) => {
      await this.store.lockPeople(manager, principal.id, calleeId);
      const settled = [
        ...(await this.settleLiveCalls(manager, principal.id, now)),
        ...(await this.settleLiveCalls(manager, calleeId, now)),
      ];
      if (await this.store.hasLiveCall(manager, principal.id)) {
        return {
          kind: 'refused' as const,
          error: new CallRejectedError('busy', 'You are already in a call.'),
          settled,
        };
      }
      const calleeBusy = await this.store.hasLiveCall(manager, calleeId);
      const call = await this.store.insert(manager, {
        id: callId,
        conversationId,
        callerId: principal.id,
        calleeId,
        media,
        provider: credentials.provider,
        callerCountry: context.flags.country ?? null,
        ringExpiresAt,
        busyAt: calleeBusy ? now : null,
      });
      return { kind: 'moved' as const, call, settled };
    });

    await this.publishAll(outcome.settled, null);
    if (outcome.kind === 'refused') throw outcome.error;

    await this.publish(outcome.call, principal.id);
    if (outcome.call.status === 'ringing') {
      await this.schedule(RING_TIMEOUT_JOB, outcome.call.id, outcome.call.ringExpiresAt);
    }
    return this.session(outcome.call, credentials);
  }

  /* ------------------------------------------------------------ answering */

  async accept(
    principal: Principal,
    callId: string,
    context: ResolvedSocialContext,
  ): Promise<CallSession> {
    // Judged where the callee is, as the caller was judged where they were.
    if (!(await this.callsOn(principal.id, context))) throw callsOff();
    const existing = await this.store.find(callId);
    if (existing === null || roleOf(existing, principal.id) === null) throw callNotFound();

    const now = this.clock();
    const limits = await this.config.get('calls.limits', regionOf(existing));
    const endsBy = new Date(now.getTime() + limits.maxDurationMinutes * 60_000);
    // The token lasts exactly as long as the call may.
    const credentials = await this.credentialsFor({
      callId,
      userId: principal.id,
      media: existing.media,
      until: endsBy,
    });
    const outcome = await this.locked(callId, principal.id, 'accept', now, () => ({
      status: 'active',
      answeredAt: now,
      endsBy,
    }));
    await this.publishAll(outcome.settled, null);
    if (outcome.kind === 'refused') throw outcome.error;

    await this.publish(outcome.call, principal.id);
    if (outcome.call.endsBy !== null) {
      await this.schedule(DURATION_LIMIT_JOB, outcome.call.id, outcome.call.endsBy);
    }
    return this.session(outcome.call, credentials);
  }

  /** Decline (callee, ringing), cancel (caller, ringing), hang up or fail (either, active). */
  async end(
    principal: Principal,
    callId: string,
    reason: 'hung_up' | 'failed' = 'hung_up',
  ): Promise<Call> {
    const existing = await this.store.find(callId);
    if (existing === null) throw callNotFound();
    const role = roleOf(existing, principal.id);
    if (role === null) throw callNotFound();
    const act: CallAct = reason === 'failed' && existing.status === 'active' ? 'fail' : 'end';
    return this.finish(principal.id, callId, act);
  }

  async decline(principal: Principal, callId: string): Promise<Call> {
    return this.finish(principal.id, callId, 'decline');
  }

  /**
   * Report a call to Trust & Safety, as a `call` case — and end it, if it is
   * still ringing or live. Reporting is never gated (`report.service.ts`): no
   * flag, no country, only trust's own daily ceiling.
   */
  async report(
    principal: Principal,
    callId: string,
    input: { readonly reason: string; readonly note?: string | undefined },
    context: ResolvedSocialContext,
  ): Promise<{ caseId: string; call: Call }> {
    const existing = await this.store.find(callId);
    if (existing === null || roleOf(existing, principal.id) === null) throw callNotFound();
    if (this.reports === null) {
      this.logger.warn('TRUST_REPORTS is absent from this process; a call report was refused');
      throw new CallRejectedError('unavailable', 'Reporting is unavailable right now.');
    }

    let caseId: string;
    try {
      const filed = await this.reports.file(
        principal.id,
        {
          entityType: 'call',
          entityId: callId,
          reason: input.reason,
          ...(input.note === undefined ? {} : { note: input.note }),
        },
        context.config,
      );
      caseId = filed.caseId;
    } catch (error) {
      if (error instanceof TrustReportRefusedError) {
        if (error.reason === 'rate_limited')
          throw new CallRejectedError('throttled', error.message);
        throw new CallRejectedError('invalid', error.message, {
          fieldErrors: [
            {
              field: error.reason === 'note_required' ? 'note' : 'reason',
              code: error.reason,
              message: error.message,
            },
          ],
        });
      }
      throw error;
    }

    const now = this.clock();
    const outcome = await this.locked(callId, principal.id, 'report', now, () => ({
      status: 'ended',
      endReason: 'reported',
      endedAt: now,
    }));
    await this.publishAll(outcome.settled, null);
    if (outcome.kind === 'refused') throw outcome.error;
    if (outcome.kind === 'moved') await this.publish(outcome.call, principal.id);
    return { caseId, call: toCall(outcome.call) };
  }

  /* -------------------------------------------------------------- timers */

  /**
   * The delayed job's half of a timer. Re-checks before acting: an answered
   * call, an ended one or a timer that is not due yet is a no-op, not a
   * failure.
   */
  async settleTimer(job: CallTimerJob): Promise<void> {
    const now = this.clock();
    const moved = await this.store.transaction(async (manager) => {
      const call = await this.store.findForUpdate(manager, job.callId);
      if (call === null) return null;
      return this.settle(manager, call, now);
    });
    if (moved !== null) await this.publish(moved, null);
  }

  /* --------------------------------------------------------------- reads */

  async get(principal: Principal, callId: string): Promise<Call> {
    const existing = await this.store.find(callId);
    if (existing === null || roleOf(existing, principal.id) === null) throw callNotFound();
    return toCall(await this.settledOnTouch(existing));
  }

  async history(principal: Principal, limit: number, cursor?: string): Promise<CallPage> {
    const take = Math.min(Math.max(limit, 1), CALL_HISTORY_MAX_LIMIT);
    const rows = await this.store.history(principal.id, take + 1, decodeCursor(cursor));
    const page = rows.slice(0, take);
    const last = page.at(-1);
    return {
      items: await Promise.all(page.map(async (row) => toCall(await this.settledOnTouch(row)))),
      nextCursor: rows.length > take && last !== undefined ? encodeCursor(last) : null,
    };
  }

  /** Whether this caller may call from here, and the limits a client draws. */
  async availability(
    principal: Principal,
    context: ResolvedSocialContext,
  ): Promise<CallAvailability> {
    const now = this.clock();
    const [on, rtc, limits, usedToday] = await Promise.all([
      this.callsOn(principal.id, context),
      this.jitsi.available(),
      this.config.get('calls.limits', context.config),
      this.store.placedSince(principal.id, utcDayStart(now)),
    ]);
    return {
      available: on && rtc,
      reason: !on ? 'flag' : rtc ? null : 'rtc_unavailable',
      video: limits.video,
      limits: {
        ringTimeoutSeconds: limits.ringTimeoutSeconds,
        maxDurationMinutes: limits.maxDurationMinutes,
        perDay: limits.perDay,
        usedToday,
      },
    };
  }

  /**
   * A party's own measurement (§19 "quality monitoring"). Only for a call
   * that was answered — a ring has no media to measure — and one per party,
   * the later replacing the earlier.
   */
  async reportQuality(principal: Principal, callId: string, body: CallQualityBody): Promise<void> {
    const existing = await this.store.find(callId);
    if (existing === null || roleOf(existing, principal.id) === null) throw callNotFound();
    if (existing.answeredAt === null) {
      throw new CallRejectedError('not_active', 'Only an answered call can be measured.', {
        call: toCall(existing),
      });
    }
    await this.store.upsertQuality(callId, principal.id, body);
  }

  /**
   * Whether a person is a party to a call, and its status — the signalling
   * gateway's question before it seats a socket. Settles a lapse first.
   */
  async seatOf(
    callId: string,
    userId: string,
  ): Promise<{ call: Call; role: 'caller' | 'callee' } | null> {
    const existing = await this.store.find(callId);
    if (existing === null) return null;
    const role = roleOf(existing, userId);
    if (role === null) return null;
    return { call: toCall(await this.settledOnTouch(existing)), role };
  }

  /* ------------------------------------------------------------ internal */

  private async finish(userId: string, callId: string, act: CallAct): Promise<Call> {
    const now = this.clock();
    const outcome = await this.locked(callId, userId, act, now, (_call, endReason) => ({
      status: 'ended',
      endReason,
      endedAt: now,
    }));
    await this.publishAll(outcome.settled, null);
    if (outcome.kind === 'refused') throw outcome.error;
    if (outcome.kind === 'moved') await this.publish(outcome.call, userId);
    return toCall(outcome.call);
  }

  /**
   * One act under the row lock: settle any lapse, ask the machine, apply.
   * Returns rather than throws, so a settled lapse commits with the refusal.
   */
  private async locked(
    callId: string,
    userId: string,
    act: CallAct,
    now: Date,
    moveOf: (call: CallRow, endReason: CallEndReason) => Parameters<CallStore['move']>[2],
  ): Promise<ActOutcome> {
    return this.store.transaction(async (manager): Promise<ActOutcome> => {
      let call = await this.store.findForUpdate(manager, callId);
      if (call === null) return { kind: 'refused', error: callNotFound(), settled: [] };
      const role = roleOf(call, userId);
      if (role === null) return { kind: 'refused', error: callNotFound(), settled: [] };

      const settled: CallRow[] = [];
      const lapse = await this.settle(manager, call, now);
      if (lapse !== null) {
        settled.push(lapse);
        call = lapse;
      }

      const decision = callTransition(machineOf(call), act, role, now);
      if (!decision.ok) {
        const refusal = decision.refusal === 'not_due' ? 'not_active' : decision.refusal;
        return {
          kind: 'refused',
          error: new CallRejectedError(refusal, refusalMessage(refusal), { call: toCall(call) }),
          settled,
        };
      }
      if (decision.status === 'unchanged') return { kind: 'unchanged', call, settled };
      const move = moveOf(call, decision.status === 'ended' ? decision.endReason : 'hung_up');
      return { kind: 'moved', call: await this.store.move(manager, call, move), settled };
    });
  }

  /** Apply a due timer to a locked row; `null` when nothing was due. */
  private async settle(manager: EntityManager, call: CallRow, now: Date): Promise<CallRow | null> {
    const act = lapsedAct(machineOf(call), now);
    if (act === null) return null;
    const decision = callTransition(machineOf(call), act, 'system', now);
    if (!decision.ok || decision.status !== 'ended') return null;
    return this.store.move(manager, call, {
      status: 'ended',
      endReason: decision.endReason,
      // A timer ends a call at its instant, not at whenever somebody noticed.
      endedAt: act === 'ring_timeout' ? call.ringExpiresAt : (call.endsBy ?? now),
    });
  }

  private async settleLiveCalls(
    manager: EntityManager,
    userId: string,
    now: Date,
  ): Promise<CallRow[]> {
    const settled: CallRow[] = [];
    for (const call of await this.store.liveCallsOf(manager, userId)) {
      // eslint-disable-next-line no-await-in-loop -- one person has at most one live call
      const moved = await this.settle(manager, call, now);
      if (moved !== null) settled.push(moved);
    }
    return settled;
  }

  /** A read that finds a lapsed row ends it, so no client is ever shown a ring that cannot be answered. */
  private async settledOnTouch(call: CallRow): Promise<CallRow> {
    const now = this.clock();
    if (lapsedAct(machineOf(call), now) === null) return call;
    const moved = await this.store.transaction(async (manager) => {
      const locked = await this.store.findForUpdate(manager, call.id);
      return locked === null ? null : ((await this.settle(manager, locked, now)) ?? locked);
    });
    if (moved === null) return call;
    if (moved.updatedAt.getTime() !== call.updatedAt.getTime()) await this.publish(moved, null);
    return moved;
  }

  private async callsOn(userId: string, context: ResolvedSocialContext): Promise<boolean> {
    return this.flags.isOn('calls', { ...context.flags, userId });
  }

  private async conversationOf(conversationId: string, userId: string): Promise<ConversationRow> {
    try {
      return (await this.conversations.requireParticipant(conversationId, userId)).conversation;
    } catch {
      throw new CallRejectedError('not_found', 'There is no such conversation.');
    }
  }

  private async otherPartyOf(conversation: ConversationRow, callerId: string): Promise<string> {
    const kinds = await this.config.get('calls.conversation_kinds', {});
    if (!kinds.includes(conversation.kind)) {
      throw new CallRejectedError('not_callable', 'This conversation cannot take calls.');
    }
    const people = await this.conversations.activeParticipants(conversation.id);
    const others = people.filter((row) => row.userId !== callerId);
    if (people.length !== 2 || others.length !== 1 || others[0] === undefined) {
      throw new CallRejectedError('not_callable', 'Calls are between two people.');
    }
    return others[0].userId;
  }

  /** `calls.require_reply`: has the callee written anything of their own here, recently? */
  private async hasWritten(conversation: ConversationRow, userId: string): Promise<boolean> {
    const recent = await this.messages.page(
      conversation.id,
      REQUIRE_REPLY_SCAN,
      undefined,
      conversation.createdAt,
    );
    return recent.some((message) => message.senderId === userId && message.kind !== 'system');
  }

  private async credentialsFor(
    input: Parameters<JitsiTokenService['issue']>[0],
  ): Promise<IssuedJitsiSession> {
    try {
      return await this.jitsi.issue(input);
    } catch (error) {
      if (error instanceof RtcUnavailableError) {
        throw new CallRejectedError('rtc_unavailable', error.message);
      }
      throw error;
    }
  }

  private session(call: CallRow, credentials: IssuedJitsiSession): CallSession {
    return {
      call: toCall(call),
      jitsi: credentials.session,
      credentialsExpireAt: credentials.expiresAt.toISOString(),
    };
  }

  private async schedule(
    job: typeof RING_TIMEOUT_JOB | typeof DURATION_LIMIT_JOB,
    callId: string,
    at: Date,
  ) {
    try {
      await this.queues.add(CALLS_QUEUE, job, { callId } satisfies CallTimerJob, {
        idempotencyKey: `call:${callId}:${job}`,
        delay: Math.max(0, at.getTime() - this.clock().getTime()),
      });
    } catch (error) {
      // The row is committed; settle-on-touch still ends it at its instant. Loud,
      // because nothing else will notice a call that rings past its timeout.
      this.logger.error(
        `could not schedule ${job} for call ${callId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }

  private async publishAll(calls: readonly CallRow[], actorId: string | null): Promise<void> {
    for (const call of calls) {
      // eslint-disable-next-line no-await-in-loop -- a handful at most, in order
      await this.publish(call, actorId);
    }
  }

  private async publish(call: CallRow, actorId: string | null): Promise<void> {
    await this.events.callUpdated({
      callId: call.id,
      conversationId: call.conversationId,
      callerId: call.callerId,
      calleeId: call.calleeId,
      media: call.media,
      status: call.status,
      endReason: call.endReason,
      actorId,
    });
  }
}

/* ---------------------------------------------------------------- helpers */

export function roleOf(call: CallRow, userId: string): Exclude<CallActor, 'system'> | null {
  if (call.callerId === userId) return 'caller';
  if (call.calleeId === userId) return 'callee';
  return null;
}

function machineOf(call: CallRow) {
  return { status: call.status, ringExpiresAt: call.ringExpiresAt, endsBy: call.endsBy };
}

function regionOf(call: CallRow) {
  return call.callerCountry === null ? {} : { region: call.callerCountry.trim() };
}

export function toCall(row: CallRow): Call {
  return CallSchema.parse({
    id: row.id,
    conversationId: row.conversationId,
    callerId: row.callerId,
    calleeId: row.calleeId,
    media: row.media,
    status: row.status,
    endReason: row.endReason,
    startedAt: row.createdAt.toISOString(),
    ringExpiresAt: row.ringExpiresAt.toISOString(),
    answeredAt: row.answeredAt?.toISOString() ?? null,
    endsBy: row.endsBy?.toISOString() ?? null,
    endedAt: row.endedAt?.toISOString() ?? null,
    durationSeconds: row.durationSeconds,
  });
}

function refusalMessage(refusal: string): string {
  switch (refusal) {
    case 'call_ended':
      return 'This call has ended.';
    case 'not_ringing':
      return 'This call is no longer ringing.';
    case 'not_active':
      return 'This call is not connected.';
    default:
      return 'Only the person being called can do that.';
  }
}

export function utcDayStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

export function encodeCursor(row: Pick<CallRow, 'createdAt' | 'id'>): string {
  return Buffer.from(`${row.createdAt.toISOString()}|${row.id}`, 'utf8').toString('base64url');
}

export function decodeCursor(cursor: string | undefined): CallCursor | undefined {
  if (cursor === undefined || cursor.length === 0) return undefined;
  const [at, id] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
  const createdAt = new Date(at ?? '');
  if (Number.isNaN(createdAt.getTime()) || id === undefined || !/^[0-9a-f-]{36}$/u.test(id)) {
    return undefined;
  }
  return { createdAt, id };
}
