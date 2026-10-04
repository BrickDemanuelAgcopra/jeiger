/**
 * Matches — the rules applied (P67 · `DATE-4`; PDD §10 "Match timers";
 * feature map §15 row 5; ADR-075).
 *
 * ## One match, from a mutual like to a chat
 *
 * 1. **Re-verify.** `dating.swiped {mutual}` arrives at least once and can
 *    arrive late, so the listener's claim is re-asked through the owners'
 *    ports: `DATING_LIKES.isMutualLike`, and both people's Date Mode through
 *    `DATING_PROFILES` (TASK-061's rule).
 * 2. **Decide who moves first**, once, from `match.first_move_rules` over the
 *    three rule inputs `matchFactsOf` answers, and whether the Opening-Move
 *    bypass holds — the mover's `opening_moves` flag and their Opening Moves.
 *    Both are stored on the row; a later profile edit does not move a match's
 *    goalposts.
 * 3. **Insert under the pair lock** — the lock a like takes — so two
 *    deliveries, or a like and a match, cannot make two rows; `UNIQUE
 *    (user_a, user_b)` is the last line.
 * 4. **Open the chat** through `MATCH_CHATS` after commit and attach it once
 *    (`attachConversation`); the call that attaches it is the one that runs
 *    the effects — the expiry job, `match.created`, `dating.new_match` per
 *    recipient — so a crash between the row and the chat is finished by the
 *    redelivered event and never doubles a notification.
 *
 * ## Timers are columns; jobs are mirrors
 *
 * `expires_at` decides. The `dating-match` job carries the instant it was
 * scheduled for and re-checks it under the row lock; an extend, a resume or a
 * rematch writes a new instant and enqueues a new job, and the stale one
 * completes having done nothing. A deadline that passed before its job ran is
 * settled by whichever act reaches the row first (`settleDue`) — the same
 * shared method the job calls, so nothing depends on BullMQ order (P47).
 *
 * Nothing that needs a connection runs while the row lock is held: the chat,
 * the jobs, the notifications and the events are `afterCommit` effects (the
 * `SwipeService` shape), and a rolled-back decision announces nothing.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import {
  extendDecision,
  extendedExpiresAt,
  firstMoveBypass,
  firstMoveDecision,
  matchExpiresAt,
  matchExpiringNoticeAt,
  snoozeActive,
  matchPairOf,
  matchTimerLapsed,
  rematchDecision,
  resumedExpiresAt,
  type DatingMatch,
  type DatingMatchPage,
  type DatingUnmatchRequest,
  type DatingUnmatchResult,
  type MatchOrigin,
} from '@jeiger/contracts';

import { jobIdFor } from '../../../infra/queue/job-options.js';
import { QueueService } from '../../../infra/queue/queue.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { ConfigValueUnavailableError } from '../../config/config-store.types.js';
import { EntitlementResolver } from '../../entitlement/can/entitlement-resolver.service.js';
import { FlagsService } from '../../flags/flags.service.js';
import { NotificationsService } from '../../notification/notifications.service.js';
import {
  DATING_PROFILES,
  type DatingProfiles,
  type MatchProfileFacts,
} from '../../profile/directory/dating-profiles.port.js';
import { MATCH_CHATS, type MatchChatsPort } from '../../social/messaging/match-chats.port.js';
import { TRUST_REPORTS, type TrustReportsPort } from '../../trust/reports/trust-reports.port.js';
import {
  extendRefused,
  extendUnconfigured,
  matchNotFound,
  rematchRefused,
} from '../dating-errors.js';
import { DatingEvents } from '../dating.events.js';
import { configContextOf, type DatingActor } from '../dating.types.js';
import { DATING_LIKES, type DatingLikes } from '../swipes/dating-likes.port.js';
import { DatingVisibilityStore } from '../visibility/dating-visibility.store.js';
import {
  hoursLeftOn,
  otherPartyOf,
  toDatingMatch,
  toRelation,
  type MatchPresence,
} from './match-projection.js';
import type { MatchRow } from './match.entity.js';
import {
  DATING_MATCH_QUEUE,
  MATCH_EXPIRE_JOB,
  MATCH_EXPIRING_JOB,
  matchJobKey,
  type MatchExpireJob,
  type MatchExpiringJob,
} from './match.jobs.js';
import { encodeCursor, MatchStore } from './match.store.js';

/** Why a `dating.swiped` envelope made no match, for the listener's log and the tests. */
export type MatchCreationSkip = 'not_mutual' | 'no_profile' | 'mode_off';

/**
 * P87c: why a scanned dating code made no match, beyond the three above.
 * `unmatched` is a pair one of them ended — terminal, and answered with the
 * same sentence a block gets, because saying which would disclose it.
 */
export type MatchScanSkip = Exclude<MatchCreationSkip, 'not_mutual'> | 'unmatched';

export type MatchCreation =
  { readonly match: MatchRow; readonly created: boolean } | { readonly skipped: MatchCreationSkip };

/** What a due job did. */
export type MatchJobOutcome = 'done' | 'skipped_stale' | 'skipped_missing' | 'sent';

/** A decision made under the lock: the row it changed, or the refusal to raise after commit. */
type Settled = { readonly row: MatchRow } | { readonly refused: Error };

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

@Injectable()
export class MatchService {
  private readonly logger = new Logger(MatchService.name);
  /** Effects registered by the transaction that owns each manager. */
  private readonly pending = new WeakMap<EntityManager, (() => Promise<void>)[]>();
  /** So an unset notice offset is logged once, not once per match. */
  private noticeUnsetLogged = false;

  constructor(
    private readonly store: MatchStore,
    private readonly config: ConfigStore,
    private readonly flags: FlagsService,
    private readonly resolver: EntitlementResolver,
    private readonly queues: QueueService,
    private readonly notifications: NotificationsService,
    private readonly events: DatingEvents,
    @Inject(DATING_PROFILES) private readonly profiles: DatingProfiles,
    @Inject(DATING_LIKES) private readonly likes: DatingLikes,
    @Inject(MATCH_CHATS) private readonly chats: MatchChatsPort,
    @Inject(TRUST_REPORTS) private readonly trust: TrustReportsPort,
    private readonly visibility: DatingVisibilityStore,
  ) {}

  /*
   * ------------------------------------------------------------- creation
   */

  /**
   * A mutual like became known. Idempotent: an existing row is returned,
   * and a row whose chat is missing gets it. Throws when the row or the
   * chat could not be made — the listener rethrows so the envelope is
   * redelivered (TASK-061's rule: an effect that would otherwise be lost).
   */
  async createFromMutualLike(a: string, b: string, now = new Date()): Promise<MatchCreation> {
    const { userA, userB } = matchPairOf(a, b);

    const existing = await this.store.findByPair(userA, userB);
    if (existing !== null) {
      await this.ensureChat(existing, now);
      return { match: (await this.store.find(existing.id)) ?? existing, created: false };
    }

    if (!(await this.likes.isMutualLike(userA, userB))) return { skipped: 'not_mutual' };
    const facts = await this.profiles.matchFactsOf([userA, userB]);
    const factsA = facts.get(userA);
    const factsB = facts.get(userB);
    if (factsA === undefined || factsB === undefined) return { skipped: 'no_profile' };
    if (!factsA.datingEnabled || !factsB.datingEnabled) return { skipped: 'mode_off' };

    const [terms, expiryHours] = await Promise.all([
      this.firstMoveFor(factsA, factsB),
      this.config.get('match.default_expiry_hours'),
    ]);

    const inserted = await this.inTransaction(async (manager) => {
      await this.store.lockPair(manager, userA, userB);
      const raced = await this.store.findByPair(userA, userB, manager);
      if (raced !== null) return { row: raced, created: false };
      const row = await this.store.insert(manager, {
        userA,
        userB,
        firstMover: terms.mover === 'a' ? userA : terms.mover === 'b' ? userB : null,
        firstMoveBypass: terms.bypass,
        expiresAt: matchExpiresAt(now, expiryHours),
        createdAt: now,
        origin: 'mutual_like',
        originEventId: null,
      });
      return { row, created: true };
    });

    await this.ensureChat(inserted.row, now);
    const row = (await this.store.find(inserted.row.id)) ?? inserted.row;
    return { match: row, created: inserted.created };
  }

  /**
   * A dating code shown at an event was scanned by another attendee
   * (P87c · `EVT-10`; ADR-108).
   *
   * Everything about the event — the kind, the window, both people's places
   * on the attendee list — was decided by `InstantMatchService` before this is
   * called, and everything about the *pair* is decided here, exactly as a
   * mutual like decides it: both in Date Mode (`matchFactsOf`, the raw column
   * — the region rule is asked of each person as they act, at the mint and at
   * the scan), the same first-move rule, the same expiry, the same chat.
   *
   * Two things are deliberately different. **No `dating_swipes` row is
   * written**: nobody liked anybody, and fabricating a like to reach the
   * existing creation path would be putting words in somebody's mouth.
   * `origin` is what records the difference instead. And **`claim` runs
   * inside the insert's transaction**: it is the scan's single-use hold on
   * the code, and a claim that throws must take the match with it, because
   * two people presenting one code is exactly one match.
   *
   * A pair that is already matched keeps its row, its origin and its timer —
   * where two people met is not rewritten by meeting again — and the code is
   * still spent, so the answer is idempotent for the scanner who retries.
   */
  async createFromEventScan(
    input: {
      readonly holderId: string;
      readonly scannerId: string;
      readonly eventId: string;
      /** Spend the code. Throw to refuse the scan and roll the match back. */
      readonly claim: (manager: EntityManager, matchId: string) => Promise<void>;
    },
    now = new Date(),
  ): Promise<{ readonly match: MatchRow; readonly created: boolean } | { skipped: MatchScanSkip }> {
    return this.createFromOrigin(
      input.holderId,
      input.scannerId,
      { origin: 'event_qr', originEventId: input.eventId },
      input.claim,
      now,
    );
  }

  /**
   * Both people accepted a Bee proposal (P105b · `DATE-7`; ADR-161).
   *
   * Instant Match's shape with a different origin: no like is written (nobody
   * swiped), the pair's own rules — both in Date Mode, the first-move rule,
   * the expiry, the chat — are decided here as for any match, and **`claim`
   * runs inside the insert's transaction**: it is Bee's answer written onto
   * the proposal, so a proposal that stopped being acceptable between the
   * read and the lock takes the match back with it. A pair already matched
   * keeps its row and origin.
   */
  async createFromBee(
    input: {
      readonly userA: string;
      readonly userB: string;
      /** Mark the proposal matched. Throw to refuse and roll the match back. */
      readonly claim: (manager: EntityManager, matchId: string) => Promise<void>;
    },
    now = new Date(),
  ): Promise<{ readonly match: MatchRow; readonly created: boolean } | { skipped: MatchScanSkip }> {
    return this.createFromOrigin(
      input.userA,
      input.userB,
      { origin: 'bee', originEventId: null },
      input.claim,
      now,
    );
  }

  /** A match that no like made — Instant Match and Bee — with the origin it came from. */
  private async createFromOrigin(
    first: string,
    second: string,
    origin: { readonly origin: MatchOrigin; readonly originEventId: string | null },
    claim: (manager: EntityManager, matchId: string) => Promise<void>,
    now: Date,
  ): Promise<{ readonly match: MatchRow; readonly created: boolean } | { skipped: MatchScanSkip }> {
    const { userA, userB } = matchPairOf(first, second);

    const facts = await this.profiles.matchFactsOf([userA, userB]);
    const factsA = facts.get(userA);
    const factsB = facts.get(userB);
    if (factsA === undefined || factsB === undefined) return { skipped: 'no_profile' };
    if (!factsA.datingEnabled || !factsB.datingEnabled) return { skipped: 'mode_off' };

    const [terms, expiryHours] = await Promise.all([
      this.firstMoveFor(factsA, factsB),
      this.config.get('match.default_expiry_hours'),
    ]);

    const outcome = await this.inTransaction(
      async (
        manager,
      ): Promise<{ row: MatchRow; created: boolean } | { skipped: MatchScanSkip }> => {
        await this.store.lockPair(manager, userA, userB);
        const existing = await this.store.findByPair(userA, userB, manager);
        if (existing !== null && existing.status === 'unmatched') return { skipped: 'unmatched' };
        const row =
          existing ??
          (await this.store.insert(manager, {
            userA,
            userB,
            firstMover: terms.mover === 'a' ? userA : terms.mover === 'b' ? userB : null,
            firstMoveBypass: terms.bypass,
            expiresAt: matchExpiresAt(now, expiryHours),
            createdAt: now,
            origin: origin.origin,
            originEventId: origin.originEventId,
          }));
        await claim(manager, row.id);
        return { row, created: existing === null };
      },
    );
    if ('skipped' in outcome) return outcome;

    await this.ensureChat(outcome.row, now);
    const row = (await this.store.find(outcome.row.id)) ?? outcome.row;
    return { match: row, created: outcome.created };
  }

  /** Who moves first and whether an Opening Move lifts it — one answer, two origins. */
  private async firstMoveFor(
    factsA: MatchProfileFacts,
    factsB: MatchProfileFacts,
  ): Promise<{ readonly mover: 'a' | 'b' | null; readonly bypass: boolean }> {
    const rules = await this.config.get('match.first_move_rules');
    const mover = firstMoveDecision(
      { gender: factsA.gender, orientations: factsA.orientations },
      { gender: factsB.gender, orientations: factsB.orientations },
      rules,
    );
    const moverFacts = mover === 'a' ? factsA : mover === 'b' ? factsB : null;
    const bypass = firstMoveBypass({
      mover,
      moverHasOpeningMove: (moverFacts?.openingMoves ?? 0) > 0,
      openingMovesOn: moverFacts === null ? false : await this.openingMovesOn(moverFacts),
    });
    return { mover, bypass };
  }

  /**
   * The chat, attached once. The call that attaches it runs the creation's
   * effects — see the header. Throws when the chat cannot be opened.
   */
  private async ensureChat(row: MatchRow, now: Date): Promise<void> {
    if (row.conversationId !== null) return;
    const chat = await this.chats.open({ matchId: row.id, userIds: [row.userA, row.userB] });
    if (!(await this.store.attachConversation(row.id, chat.conversationId))) return;

    await this.scheduleTimers(row, now);
    await this.events.matchCreated({
      matchId: row.id,
      userIds: [row.userA, row.userB],
      expiresAt: row.expiresAt,
    });
    await this.notifyNewMatch(
      { ...row, conversationId: chat.conversationId },
      now,
      `dating-new-match:${row.id}:${String(row.rematchCount)}`,
    );
  }

  /** `opening_moves` resolved for the mover — a region where it is off has no Opening Moves to answer. */
  private async openingMovesOn(facts: MatchProfileFacts): Promise<boolean> {
    try {
      return await this.flags.isOn('opening_moves', {
        userId: facts.userId,
        userType: 'consumer',
        ...(facts.country === null ? {} : { country: facts.country }),
      });
    } catch (error) {
      // Every flag failure resolves off (CLAUDE.md, flags): no bypass.
      this.logger.warn(`could not resolve opening_moves for ${facts.userId}: ${messageOf(error)}`);
      return false;
    }
  }

  /*
   * ----------------------------------------------------------- first move
   */

  /**
   * A message landed in a match chat. Recorded once (`first_message_at IS
   * NULL`), from the synchronous `afterSent` hook and again from
   * `message.sent`; the second caller finds nothing to do.
   */
  async recordFirstMove(conversationId: string, senderId: string, at: Date): Promise<boolean> {
    const row = await this.store.recordFirstMove(conversationId, at);
    if (row === null) return false;
    await this.cancelTimers(row);
    await this.events.matchUpdated({
      matchId: row.id,
      userIds: [row.userA, row.userB],
      change: 'first_move',
      expiresAt: row.expiresAt,
      actorId: senderId,
    });
    return true;
  }

  /*
   * ------------------------------------------------------- extend, rematch
   */

  /** The route carries `@Requires('dating.extend')`; the guard spent the unit. */
  async extend(actor: DatingActor, matchId: string, now = new Date()): Promise<DatingMatch> {
    const [limit, hours] = await Promise.all([
      this.extendLimit(),
      this.config.get('match.extend_hours', configContextOf(actor)),
    ]);
    if (limit === null) throw extendUnconfigured();

    /*
     * A refusal is decided inside the transaction and raised outside it: a
     * deadline settled here must commit even when the extend is refused, and
     * a throw would roll the settlement back with the refusal (P58's rule).
     */
    const outcome = await this.inTransaction(async (manager): Promise<Settled> => {
      const locked = await this.requireLocked(manager, matchId, actor.userId);
      const settled = await this.settleDue(manager, locked, now);
      // A deadline settled just now is told "expired — rematch", not "not active".
      if (settled.status === 'expired' && locked.status === 'active') {
        return { refused: extendRefused('expired') };
      }
      const decision = extendDecision(toRelation(settled), limit, now);
      if (decision !== 'extend') return { refused: extendRefused(decision) };

      const updated = await this.store.update(manager, settled.id, {
        expiresAt: extendedExpiresAt(settled.expiresAt, hours),
        extendCount: settled.extendCount + 1,
      });
      await this.afterCommit(manager, async () => {
        await this.cancelTimers(settled);
        await this.scheduleTimers(updated, now);
        await this.events.matchUpdated({
          matchId: updated.id,
          userIds: [updated.userA, updated.userB],
          change: 'extended',
          expiresAt: updated.expiresAt,
          actorId: actor.userId,
        });
      });
      return { row: updated };
    });
    if ('refused' in outcome) throw outcome.refused;
    return this.project(actor, outcome.row, now);
  }

  /** The route carries `@Requires('dating.rematch')`; the guard spent the unit. */
  async rematch(actor: DatingActor, matchId: string, now = new Date()): Promise<DatingMatch> {
    const expiryHours = await this.config.get('match.default_expiry_hours', configContextOf(actor));

    const outcome = await this.inTransaction(async (manager): Promise<Settled> => {
      const locked = await this.requireLocked(manager, matchId, actor.userId);
      const settled = await this.settleDue(manager, locked, now);
      const decision = rematchDecision(toRelation(settled));
      if (decision !== 'rematch') return { refused: rematchRefused(decision) };

      const updated = await this.store.update(manager, settled.id, {
        status: 'active',
        expiresAt: matchExpiresAt(now, expiryHours),
        pausedAt: null,
        firstMessageAt: null,
        extendCount: 0,
        rematchCount: settled.rematchCount + 1,
        expiredAt: null,
      });
      await this.afterCommit(manager, async () => {
        try {
          await this.chats.reopen(updated.id);
        } catch (error) {
          // The row is active and the gate lets both write; a chat that stayed
          // hidden reappears with the first message's timeline bump.
          this.logger.error(
            `could not reopen the chat of match ${updated.id}: ${messageOf(error)}`,
          );
        }
        await this.scheduleTimers(updated, now);
        await this.events.matchUpdated({
          matchId: updated.id,
          userIds: [updated.userA, updated.userB],
          change: 'rematched',
          expiresAt: updated.expiresAt,
          actorId: actor.userId,
        });
        await this.notifyNewMatch(
          updated,
          now,
          `dating-new-match:${updated.id}:${String(updated.rematchCount)}`,
        );
      });
      return { row: updated };
    });
    if ('refused' in outcome) throw outcome.refused;
    return this.project(actor, outcome.row, now);
  }

  /*
   * -------------------------------------------------------------- unmatch
   */

  /**
   * Terminal. The chat is hidden for both (`MATCH_CHATS.hide`) and a report,
   * when asked for, is filed through `TRUST_REPORTS` **after** the unmatch
   * committed and best-effort: the unmatch stands whatever trust answers.
   */
  async unmatch(
    actor: DatingActor,
    matchId: string,
    input: DatingUnmatchRequest,
    now = new Date(),
  ): Promise<DatingUnmatchResult> {
    let reported = false;
    const row = await this.inTransaction(async (manager) => {
      const locked = await this.requireLocked(manager, matchId, actor.userId);
      if (locked.status === 'unmatched') return locked;

      const updated = await this.store.update(manager, locked.id, {
        status: 'unmatched',
        unmatchedBy: actor.userId,
        unmatchedAt: now,
        pausedAt: null,
      });
      await this.afterCommit(manager, async () => {
        try {
          await this.chats.hide(updated.id);
        } catch (error) {
          // The gate refuses every send on an unmatched row; hiding is the inbox's tidiness.
          this.logger.error(`could not hide the chat of match ${updated.id}: ${messageOf(error)}`);
        }
        await this.cancelTimers(updated);
        await this.events.matchUpdated({
          matchId: updated.id,
          userIds: [updated.userA, updated.userB],
          change: 'unmatched',
          expiresAt: updated.expiresAt,
          actorId: actor.userId,
        });
      });
      return updated;
    });

    if (input.report !== undefined && row.unmatchedBy === actor.userId) {
      reported = await this.fileReport(actor, otherPartyOf(row, actor.userId), input.report);
    }
    return {
      matchId: row.id,
      unmatchedAt: (row.unmatchedAt ?? now).toISOString(),
      reported,
    };
  }

  private async fileReport(
    actor: DatingActor,
    reportedUserId: string,
    report: NonNullable<DatingUnmatchRequest['report']>,
  ): Promise<boolean> {
    try {
      await this.trust.file(
        actor.userId,
        {
          entityType: 'user',
          entityId: reportedUserId,
          reason: report.reason,
          ...(report.note === undefined ? {} : { note: report.note }),
        },
        configContextOf(actor),
      );
      return true;
    } catch (error) {
      this.logger.warn(
        `unmatch by ${actor.userId} stands, but the report on ${reportedUserId} was not filed: ${messageOf(error)}`,
      );
      return false;
    }
  }

  /*
   * ------------------------------------------------------ reads and views
   */

  async list(
    actor: DatingActor,
    query: {
      readonly status?: DatingMatch['status'] | undefined;
      readonly cursor?: string | null;
      readonly limit: number;
    },
    now = new Date(),
  ): Promise<DatingMatchPage> {
    const rows = await this.store.listFor(actor.userId, {
      status: query.status,
      cursor: query.cursor ?? null,
      limit: query.limit + 1,
    });
    const page = rows.slice(0, query.limit);
    const [rules, presence] = await Promise.all([
      this.projectionRules(actor),
      this.presenceOf(page, actor.userId, now),
    ]);
    const last = page.at(-1);
    return {
      items: page.map((row) => toDatingMatch(row, actor.userId, now, rules, presence.get(row.id))),
      nextCursor: rows.length > query.limit && last !== undefined ? encodeCursor(last) : null,
    };
  }

  async get(actor: DatingActor, matchId: string, now = new Date()): Promise<DatingMatch> {
    const row = await this.store.find(matchId);
    if (row === null || !isParty(row, actor.userId)) throw matchNotFound();
    return this.project(actor, row, now);
  }

  private async project(actor: DatingActor, row: MatchRow, now: Date): Promise<DatingMatch> {
    const [rules, presence] = await Promise.all([
      this.projectionRules(actor),
      this.presenceOf([row], actor.userId, now),
    ]);
    return toDatingMatch(row, actor.userId, now, rules, presence.get(row.id));
  }

  /**
   * P71 · `DATE-7`, per row: whether a pause is a snooze pause (both people
   * are in Date Mode, so the chat stays writable — "keep chats") and the other
   * person's Away status. One read of each table for a page.
   */
  private async presenceOf(
    rows: readonly MatchRow[],
    viewerId: string,
    now: Date,
  ): Promise<ReadonlyMap<string, MatchPresence>> {
    const paused = rows.filter((row) => row.pausedAt !== null);
    const people = [...new Set(rows.flatMap((row) => [row.userA, row.userB]))];
    const [visibility, facts] = await Promise.all([
      this.visibility.findMany(people),
      paused.length === 0
        ? Promise.resolve(new Map<string, { datingEnabled: boolean }>())
        : this.profiles.matchFactsOf([...new Set(paused.flatMap((r) => [r.userA, r.userB]))]),
    ]);
    const out = new Map<string, MatchPresence>();
    for (const row of rows) {
      const other = otherPartyOf(row, viewerId);
      const state = visibility.get(other);
      const away =
        state !== undefined &&
        snoozeActive({ snoozedAt: state.snoozedAt, snoozeUntil: state.snoozeUntil }, now)
          ? {
              statusKey: state.snoozeStatusKey,
              until: state.snoozeUntil === null ? null : state.snoozeUntil.toISOString(),
            }
          : null;
      const snoozePause =
        row.pausedAt !== null &&
        facts.get(row.userA)?.datingEnabled === true &&
        facts.get(row.userB)?.datingEnabled === true;
      out.set(row.id, { counterpartAway: away, snoozePause });
    }
    return out;
  }

  private async projectionRules(actor: DatingActor) {
    const context = configContextOf(actor);
    const [extendHours, extendLimit, extendGrant, rematchGrant, effects] = await Promise.all([
      this.config.get('match.extend_hours', context),
      this.extendLimit(),
      this.resolver.can(actor.entitlement, 'dating.extend', { consume: false }),
      this.resolver.can(actor.entitlement, 'dating.rematch', { consume: false }),
      this.config.get('dating.mode_off_effects', context),
    ]);
    return {
      extendHours,
      extendLimit,
      extendGrant: extendGrant.allowed
        ? { allowed: true }
        : { allowed: false, reason: extendGrant.reason },
      rematchGrant: rematchGrant.allowed
        ? { allowed: true }
        : { allowed: false, reason: rematchGrant.reason },
      chatsWritableWhenModeOff: effects.chatsWritable,
    };
  }

  /** `match.extend_limit`, or `null` while no administrator has written a row (PRD §12 q7). */
  private async extendLimit(): Promise<number | null> {
    try {
      return await this.config.get('match.extend_limit');
    } catch (error) {
      if (error instanceof ConfigValueUnavailableError) return null;
      throw error;
    }
  }

  /*
   * ------------------------------------------------------ the due jobs
   */

  /** `match-expire` fell due. Acts only if the row still says that instant. */
  async expire(job: MatchExpireJob, now = new Date()): Promise<MatchJobOutcome> {
    return this.inTransaction(async (manager) => {
      const row = await this.store.lockRow(manager, job.matchId);
      if (row === null) return 'skipped_missing';
      if (
        row.expiresAt.toISOString() !== job.expiresAt ||
        !matchTimerLapsed(toRelation(row), now)
      ) {
        return 'skipped_stale';
      }
      await this.expireLocked(manager, row, now);
      return 'done';
    });
  }

  /**
   * `match-expiring` fell due for one person. Re-checked under the lock —
   * the window may have been extended, answered, paused or ended — and the
   * notice is enqueued after commit.
   */
  async remindExpiring(job: MatchExpiringJob, now = new Date()): Promise<MatchJobOutcome> {
    return this.inTransaction(async (manager) => {
      const row = await this.store.lockRow(manager, job.matchId);
      if (row === null) return 'skipped_missing';
      if (
        row.expiresAt.toISOString() !== job.expiresAt ||
        row.status !== 'active' ||
        row.firstMessageAt !== null ||
        row.pausedAt !== null ||
        !isParty(row, job.userId)
      ) {
        return 'skipped_stale';
      }
      await this.afterCommit(manager, () =>
        this.notify(
          'dating.match_expiring',
          row,
          job.userId,
          now,
          `dating-match-expiring:${matchJobKey({ name: MATCH_EXPIRING_JOB, ...job })}`,
        ),
      );
      return 'sent';
    });
  }

  /**
   * A deadline that passed before its job ran is settled by whichever act
   * reaches the row first — the same method the job calls (P47's rule).
   */
  private async settleDue(manager: EntityManager, row: MatchRow, now: Date): Promise<MatchRow> {
    if (!matchTimerLapsed(toRelation(row), now)) return row;
    return this.expireLocked(manager, row, now);
  }

  private async expireLocked(manager: EntityManager, row: MatchRow, now: Date): Promise<MatchRow> {
    const updated = await this.store.update(manager, row.id, { status: 'expired', expiredAt: now });
    await this.afterCommit(manager, () =>
      this.events.matchUpdated({
        matchId: updated.id,
        userIds: [updated.userA, updated.userB],
        change: 'expired',
        expiresAt: updated.expiresAt,
        actorId: null,
      }),
    );
    return updated;
  }

  /*
   * ------------------------------------------------- Date Mode off and on
   */

  /**
   * `user.mode_changed` off, with `dating.mode_off_effects.pauseMatchTimers`:
   * every running window of this person stops counting. Idempotent — a
   * paused row is not re-paused.
   *
   * P71 · `DATE-7`: a **snooze** pauses always — feature map §15 lists timer
   * exclusion as what Snooze is, not as an administrator's option.
   */
  async pauseFor(
    userId: string,
    now = new Date(),
    reason: 'mode_off' | 'snooze' = 'mode_off',
  ): Promise<number> {
    if (reason === 'mode_off' && !(await this.pausesTimers(userId))) return 0;
    let paused = 0;
    for (const candidate of await this.store.runningFor(userId)) {
      // oxlint-disable-next-line no-await-in-loop -- one row lock at a time.
      const done = await this.inTransaction(async (manager) => {
        const row = await this.store.lockRow(manager, candidate.id);
        if (
          row === null ||
          row.status !== 'active' ||
          row.firstMessageAt !== null ||
          row.pausedAt !== null
        ) {
          return false;
        }
        const updated = await this.store.update(manager, row.id, { pausedAt: now });
        await this.afterCommit(manager, () =>
          this.events.matchUpdated({
            matchId: updated.id,
            userIds: [updated.userA, updated.userB],
            change: 'paused',
            expiresAt: updated.expiresAt,
            actorId: userId,
          }),
        );
        return true;
      });
      if (done) paused += 1;
    }
    return paused;
  }

  /**
   * `user.mode_changed` on: a paused window resumes — shifted by exactly the
   * pause — **if the other person's Date Mode is on too**; otherwise it stays
   * paused for them. Idempotent.
   *
   * P71 · `DATE-7`: and only while **neither** person is snoozed, the actor
   * included — Date Mode on while snoozed, or a snooze ending while Date Mode
   * is off, resumes nothing. The two reasons to pause are one condition to
   * resume, so whichever lifts last is the one that resumes.
   */
  async resumeFor(userId: string, now = new Date()): Promise<number> {
    if (!(await this.presentInDating(userId, now))) return 0;
    let resumed = 0;
    for (const candidate of await this.store.pausedFor(userId)) {
      const other = otherPartyOf(candidate, userId);
      // oxlint-disable-next-line no-await-in-loop -- one read per match, one row lock at a time.
      if (!(await this.presentInDating(other, now))) continue;

      // oxlint-disable-next-line no-await-in-loop
      const done = await this.inTransaction(async (manager) => {
        const row = await this.store.lockRow(manager, candidate.id);
        if (row === null || row.status !== 'active' || row.pausedAt === null) return false;
        const updated = await this.store.update(manager, row.id, {
          expiresAt: resumedExpiresAt(row.expiresAt, row.pausedAt, now),
          pausedAt: null,
        });
        await this.afterCommit(manager, async () => {
          await this.scheduleTimers(updated, now);
          await this.events.matchUpdated({
            matchId: updated.id,
            userIds: [updated.userA, updated.userB],
            change: 'resumed',
            expiresAt: updated.expiresAt,
            actorId: userId,
          });
        });
        return true;
      });
      if (done) resumed += 1;
    }
    return resumed;
  }

  /** In Date Mode and not snoozed — the condition a paused window needs of each person. */
  private async presentInDating(userId: string, now: Date): Promise<boolean> {
    const [facts, visibility] = await Promise.all([
      this.profiles.matchFactsOf([userId]).then((map) => map.get(userId)),
      this.visibility.find(userId),
    ]);
    if (facts === undefined || !facts.datingEnabled) return false;
    return !snoozeActive(
      { snoozedAt: visibility.snoozedAt, snoozeUntil: visibility.snoozeUntil },
      now,
    );
  }

  private async pausesTimers(userId: string): Promise<boolean> {
    const facts = (await this.profiles.matchFactsOf([userId])).get(userId);
    const effects = await this.config.get(
      'dating.mode_off_effects',
      facts?.country === null || facts?.country === undefined ? {} : { region: facts.country },
    );
    return effects.pauseMatchTimers;
  }

  /*
   * ------------------------------------------------------- jobs and mail
   */

  /**
   * The expiry job for this row's deadline, and — when
   * `match.expiring_notice_hours` is set — one notice job per person. Best
   * effort: a job that could not be enqueued costs a late expiry that the
   * next act on the row settles (`settleDue`), never the match.
   */
  private async scheduleTimers(row: MatchRow, now: Date): Promise<void> {
    if (row.status !== 'active' || row.firstMessageAt !== null || row.pausedAt !== null) return;
    const expiresAt = row.expiresAt.toISOString();
    try {
      const expire: MatchExpireJob = { matchId: row.id, expiresAt };
      await this.queues.add(DATING_MATCH_QUEUE, MATCH_EXPIRE_JOB, expire, {
        delay: Math.max(0, row.expiresAt.getTime() - now.getTime()),
        idempotencyKey: matchJobKey({ name: MATCH_EXPIRE_JOB, ...expire }),
      });

      const noticeHours = await this.expiringNoticeHours();
      const fireAt =
        noticeHours === null ? null : matchExpiringNoticeAt(row.expiresAt, noticeHours, now);
      if (fireAt === null) return;
      for (const userId of [row.userA, row.userB]) {
        const notice: MatchExpiringJob = { matchId: row.id, expiresAt, userId };
        // oxlint-disable-next-line no-await-in-loop -- two jobs, in order.
        await this.queues.add(DATING_MATCH_QUEUE, MATCH_EXPIRING_JOB, notice, {
          delay: Math.max(0, fireAt.getTime() - now.getTime()),
          idempotencyKey: matchJobKey({ name: MATCH_EXPIRING_JOB, ...notice }),
        });
      }
    } catch (error) {
      this.logger.error(`could not schedule the timers of match ${row.id}: ${messageOf(error)}`);
    }
  }

  /** Hygiene, not the guarantee: every job re-checks the row. Never throws. */
  private async cancelTimers(row: MatchRow): Promise<void> {
    const expiresAt = row.expiresAt.toISOString();
    try {
      const queue = this.queues.queueFor(DATING_MATCH_QUEUE);
      await Promise.all([
        queue.remove(jobIdFor(matchJobKey({ name: MATCH_EXPIRE_JOB, matchId: row.id, expiresAt }))),
        ...[row.userA, row.userB].map(async (userId) =>
          queue.remove(
            jobIdFor(matchJobKey({ name: MATCH_EXPIRING_JOB, matchId: row.id, expiresAt, userId })),
          ),
        ),
      ]);
    } catch (error) {
      this.logger.warn(
        `could not remove the timers of match ${row.id}; delivery will refuse them: ${messageOf(error)}`,
      );
    }
  }

  private async expiringNoticeHours(): Promise<number | null> {
    try {
      return await this.config.get('match.expiring_notice_hours');
    } catch (error) {
      if (!(error instanceof ConfigValueUnavailableError)) throw error;
      if (!this.noticeUnsetLogged) {
        this.noticeUnsetLogged = true;
        this.logger.log(
          'match.expiring_notice_hours has no value; no "expiring match" notice is sent. ' +
            'Set the key to enable it.',
        );
      }
      return null;
    }
  }

  /** `dating.new_match`, one trigger per recipient with the recipient in the key (P60). */
  private async notifyNewMatch(row: MatchRow, now: Date, keyPrefix: string): Promise<void> {
    for (const userId of [row.userA, row.userB]) {
      // oxlint-disable-next-line no-await-in-loop -- each enqueued on its own, so one failure cannot silence the other.
      await this.notify('dating.new_match', row, userId, now, `${keyPrefix}:${userId}`);
    }
  }

  private async notify(
    templateKey: 'dating.new_match' | 'dating.match_expiring',
    row: MatchRow,
    userId: string,
    now: Date,
    idempotencyKey: string,
  ): Promise<void> {
    try {
      await this.notifications.trigger({
        templateKey,
        recipients: [{ userId }],
        variables: {
          matchId: row.id,
          conversationId: row.conversationId,
          hoursLeft: hoursLeftOn(row.expiresAt, now),
          youMoveFirst: row.firstMover === userId && !row.firstMoveBypass,
        },
        idempotencyKey,
      });
    } catch (error) {
      this.logger.warn(
        `could not trigger ${templateKey} for ${userId} on match ${row.id}: ${messageOf(error)}`,
      );
    }
  }

  /*
   * ------------------------------------------------------------- plumbing
   */

  /** The row `FOR UPDATE`, if it is this person's. */
  private async requireLocked(
    manager: EntityManager,
    matchId: string,
    userId: string,
  ): Promise<MatchRow> {
    const row = await this.store.lockRow(manager, matchId);
    if (row === null || !isParty(row, userId)) throw matchNotFound();
    return row;
  }

  /** `store.transaction`, then the registered effects in order (the `SwipeService` shape). */
  private async inTransaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    const effects: (() => Promise<void>)[] = [];
    const result = await this.store.transaction(async (manager) => {
      this.pending.set(manager, effects);
      try {
        return await work(manager);
      } finally {
        this.pending.delete(manager);
      }
    });
    for (const effect of effects) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- effects run in the order they were registered
        await effect();
      } catch (error) {
        this.logger.error(`an after-commit effect failed: ${messageOf(error)}`);
      }
    }
    return result;
  }

  private async afterCommit(manager: EntityManager, effect: () => Promise<void>): Promise<void> {
    const queue = this.pending.get(manager);
    if (queue === undefined) {
      await effect();
      return;
    }
    queue.push(effect);
  }
}

export function isParty(row: Pick<MatchRow, 'userA' | 'userB'>, userId: string): boolean {
  return row.userA === userId || row.userB === userId;
}
