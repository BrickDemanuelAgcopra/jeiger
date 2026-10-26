/**
 * Organizer broadcasts — the send, the campaign record, the recipient's read,
 * the export and the fan-out (P88a · `NOT-1`, `SOC-4`; ADR-112).
 *
 * ## The order a send is asked in
 *
 * 1. **The flag** (`organizer_broadcasts`, `gates: []`, so nobody else asks it —
 *    P82b). Asked at the acts that begin something: the preview, the send,
 *    the export. Never at a campaign history or a recipient's read.
 * 2. **The audience's shape** — whether this subject answers that audience at
 *    all (`BROADCAST_AUDIENCES_BY_SUBJECT`).
 * 3. **The subject**, through its owner's registered source: 404 for an id
 *    that names nothing this module can address.
 * 4. **The owner's rule** — `mayBroadcast`. No role or permission is read here.
 * 5. **The copy and the segment**, field by field (`config` limits; a custom
 *    segment's people each in the subject's population; a saved segment —
 *    P100e — asks `broadcast_segments` too, must be the subject's own, and is
 *    counted now and frozen on the row as the rules it was sent with).
 * 6. **The throttle**, under two advisory locks (sender, then subject), counted
 *    from `organizer_broadcasts` itself — PostgreSQL is authoritative, so there
 *    is no store whose outage would let a burst through.
 *
 * The row is written in the throttle's transaction and the first fan-out page
 * is enqueued **after** it commits: a job enqueued inside a transaction that
 * then rolled back would send a broadcast that does not exist.
 *
 * ## The fan-out
 *
 * One page is one job ({@link fanOutPage}): read up to
 * `broadcast.page_size` people after the cursor from the owner's source,
 * leave the sender out, record them, trigger **one** notification for the
 * page — the sentence is identical for everybody on it (P82a) — then hand the
 * next cursor back to the processor, which enqueues it. The audience is read
 * as it is *now*, so somebody who left the group since the send is not
 * messaged. A failed read throws and the job is retried; a job that runs out
 * of retries marks the broadcast `failed`.
 *
 * A campaign to a saved segment pages the subject's **members** and narrows
 * each page by the frozen rules (`SegmentService.matching`), so a page may
 * address fewer people than it read, and the cursor is still the members'.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  BROADCAST_CUSTOM_MAX,
  broadcastAudienceAllowed,
  broadcastThrottleDecision,
  toCsv,
  type BroadcastAudience,
  type BroadcastAudienceKind,
  type BroadcastAudiencePreview,
  type BroadcastList,
  type BroadcastRules,
  type BroadcastSubjectType,
  type BroadcastView,
  type BroadcastWindowLimit,
  type ConfigContext,
  type FlagContext,
  type ReceivedBroadcast,
  type SegmentRule,
} from '@jeiger/contracts';

import { QueueService } from '../../../infra/queue/queue.service.js';
import type { EntitlementContext } from '../../entitlement/can/entitlement-context.js';
import { EntitlementResolver } from '../../entitlement/can/entitlement-resolver.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { FlagsService } from '../../flags/flags.service.js';
import {
  PROFILE_NAMES,
  type ProfileNameLookup,
} from '../../profile/directory/profile-names.port.js';
import { NotificationsService } from '../notifications.service.js';
import {
  BroadcastAudienceRegistry,
  PLATFORM_SENDER_NAME,
  UnknownBroadcastSubjectError,
  type BroadcastAudiencePage,
  type BroadcastAudienceSource,
  type BroadcastRuleAudience,
} from './broadcast-audience.registry.js';
import {
  badAudience,
  blastCapability,
  blastLimit,
  broadcastMissing,
  broadcastNotFound,
  broadcastNotPermitted,
  broadcastsOff,
  broadcastThrottled,
  emptyAudience,
  exportTooLarge,
  invalidBroadcast,
  tooManyUnanswered,
  type BroadcastFieldError,
} from './broadcast-errors.js';
import {
  BROADCAST_FANOUT_JOB,
  BROADCAST_QUEUE,
  fanoutKey,
  type BroadcastFanoutJob,
} from './broadcast.jobs.js';
import { BroadcastStore, type BroadcastRecord } from './broadcast.store.js';
import { SegmentService } from './segments/segment.service.js';

/** The template every page triggers. */
export const BROADCAST_TEMPLATE_KEY = 'events.organizer_broadcast';
/** TASK-174 (q1281): the same message to somebody with no account, by email, with the bare link. */
export const BROADCAST_CONTACT_TEMPLATE_KEY = 'events.broadcast_contact';

/**
 * The most rows one export carries. A constant rather than a config row: it
 * bounds what one request builds in memory, which is an operational limit
 * like a body-size cap, not a product rule (ADR-112 §6).
 */
export const BROADCAST_EXPORT_MAX_ROWS = 50_000;

/** How many rows of the export are read per round trip. */
const EXPORT_PAGE_SIZE = 1_000;

/** How many broadcasts a subject's campaign list shows. */
const LIST_LIMIT = 50;

/** What a broadcast calls its sender when the account has no display name. */
const UNNAMED_SENDER = 'An organizer';

export interface BroadcastActor {
  readonly userId: string;
  readonly entitlement: EntitlementContext;
}

export interface SendBroadcastInput {
  readonly subjectType: BroadcastSubjectType;
  readonly subjectId: string;
  readonly audience: BroadcastAudience;
  readonly title: string;
  readonly body: string;
}

export interface FanOutResult {
  /** People this page recorded and notified. */
  readonly addressed: number;
  /** The next page to run, or `null` when this broadcast is finished. */
  readonly next: BroadcastFanoutJob | null;
}

export interface BroadcastExport {
  readonly filename: string;
  readonly csv: string;
}

function flagContextOf(actor: BroadcastActor): FlagContext {
  const { audience, country, city } = actor.entitlement;
  return {
    userId: actor.userId,
    ...(audience === undefined ? {} : { userType: audience }),
    ...(country === undefined ? {} : { country }),
    ...(city === undefined ? {} : { city }),
  };
}

function configContextOf(actor: BroadcastActor): ConfigContext {
  const region = actor.entitlement.country;
  return region === undefined ? {} : { region };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

@Injectable()
export class BroadcastService {
  private readonly logger = new Logger(BroadcastService.name);

  constructor(
    private readonly store: BroadcastStore,
    private readonly registry: BroadcastAudienceRegistry,
    private readonly flags: FlagsService,
    private readonly config: ConfigStore,
    private readonly notifications: NotificationsService,
    private readonly queues: QueueService,
    @Optional() @Inject(PROFILE_NAMES) private readonly names?: ProfileNameLookup,
    @Optional() private readonly segments?: SegmentService,
    @Optional() private readonly resolver?: EntitlementResolver,
  ) {}

  /* ---------------------------------------------------------------- reads */

  /**
   * What a composer may offer (P88d): the flag for this caller, the copy
   * lengths and the two throttle windows, resolved for the request's region.
   *
   * Not behind the flag — it is the read that says the flag is off — and not
   * about a subject, because none of these rules is: a group and an event
   * have the same limits, and who may address a subject is the send's
   * question. It answers nothing a stranger could not learn from a refusal.
   */
  async rules(actor: BroadcastActor): Promise<BroadcastRules> {
    let open = true;
    try {
      await this.assertOn(actor);
    } catch {
      open = false;
    }
    const context = configContextOf(actor);
    const [titleMaxLength, bodyMaxLength, subjectLimit, senderLimit] = await Promise.all([
      this.config.get('broadcast.title_max_length', context),
      this.config.get('broadcast.body_max_length', context),
      this.config.get('broadcast.subject_limit', context),
      this.config.get('broadcast.sender_limit', context),
    ]);
    return { open, titleMaxLength, bodyMaxLength, subjectLimit, senderLimit };
  }

  /** How many people an audience would reach now. */
  async preview(
    actor: BroadcastActor,
    subjectType: BroadcastSubjectType,
    subjectId: string,
    audience: BroadcastAudienceKind,
  ): Promise<BroadcastAudiencePreview> {
    await this.assertOn(actor);
    const rule = this.ruleAudience(subjectType, audience);
    const source = await this.authorised(actor, subjectType, subjectId);
    const count = await source.count(subjectId, rule);
    return { subjectType, subjectId, audience, count };
  }

  /** A subject's campaigns, newest first, with their figures. Not behind the flag. */
  async list(
    actor: BroadcastActor,
    subjectType: BroadcastSubjectType,
    subjectId: string,
  ): Promise<BroadcastList> {
    await this.authorised(actor, subjectType, subjectId);
    const rows = await this.store.listForSubject(subjectType, subjectId, LIST_LIMIT);
    return { items: await this.views(rows) };
  }

  /**
   * One campaign. Its sender may always read it; anybody else only while the
   * owner's rule lets them broadcast to the subject — a co-organizer reads the
   * group's history, a former one does not.
   */
  async detail(actor: BroadcastActor, broadcastId: string): Promise<BroadcastView> {
    const row = await this.store.findById(broadcastId);
    if (row === undefined) throw broadcastMissing();
    if (row.senderUserId !== actor.userId) {
      const allowed = await this.mayBroadcast(actor.userId, row.subjectType, row.subjectId);
      if (!allowed) throw broadcastMissing();
    }
    const [view] = await this.views([row]);
    return view as BroadcastView;
  }

  /**
   * A broadcast as its recipient reads it — the page its notification's deep
   * link opens. Only somebody it was sent to may read it; anybody else gets
   * the same 404 as a broadcast that does not exist. The first read stamps
   * `opened_at`, best-effort: a message that could not be counted still opens.
   */
  async received(
    actor: BroadcastActor,
    broadcastId: string,
    now: Date,
  ): Promise<ReceivedBroadcast> {
    const row = await this.store.findById(broadcastId);
    if (row === undefined || !(await this.store.isRecipient(broadcastId, actor.userId))) {
      throw broadcastMissing();
    }
    try {
      await this.store.markOpened(broadcastId, actor.userId, now);
    } catch (error) {
      this.logger.warn(`could not stamp broadcast ${broadcastId} as opened: ${messageOf(error)}`);
    }
    return {
      id: row.id,
      subjectType: row.subjectType,
      subjectId: row.subjectId,
      subjectName: row.subjectName,
      senderName: row.senderName,
      title: row.title,
      body: row.body,
      sentAt: row.createdAt.toISOString(),
    };
  }

  /**
   * The audience as a CSV — §32's "Mailchimp-style export".
   *
   * **No email address and no phone number** (PRD §12 q692): an account's
   * address is `identity`'s and is disclosed to nobody, and a member who joined
   * a group did not agree to be put on its organizer's mailing list. The export
   * is who is in the audience and the owner's facts about them.
   */
  async export(
    actor: BroadcastActor,
    subjectType: BroadcastSubjectType,
    subjectId: string,
    audience: BroadcastAudienceKind,
  ): Promise<BroadcastExport> {
    await this.assertOn(actor);
    const rule = this.ruleAudience(subjectType, audience);
    const source = await this.authorised(actor, subjectType, subjectId);
    const total = await source.count(subjectId, rule);
    if (total > BROADCAST_EXPORT_MAX_ROWS) throw exportTooLarge(BROADCAST_EXPORT_MAX_ROWS);

    const rows: (string | number | null)[][] = [];
    let cursor: string | null = null;
    do {
      // Sequential by construction: each page's cursor is the last page's end.
      // oxlint-disable-next-line no-await-in-loop -- keyset paging
      const page = await source.page(subjectId, rule, cursor, EXPORT_PAGE_SIZE);
      if (page.userIds.length > 0) {
        // oxlint-disable-next-line no-await-in-loop -- one page's names and cells, then the next page
        const [names, cells] = await Promise.all([
          this.displayNames(page.userIds),
          source.exportCells(subjectId, page.userIds),
        ]);
        for (const userId of page.userIds) {
          const own = cells.get(userId);
          // Absent: they left between the page read and the cells read.
          if (own === undefined) continue;
          rows.push([userId, names.get(userId) ?? null, ...own]);
        }
      }
      cursor = page.nextCursor;
    } while (cursor !== null && rows.length < BROADCAST_EXPORT_MAX_ROWS);

    return {
      filename: `${subjectType}-${subjectId}-${audience}.csv`,
      csv: toCsv(['user_id', 'display_name', ...source.exportColumns], rows),
    };
  }

  /* ----------------------------------------------------------------- send */

  async send(actor: BroadcastActor, input: SendBroadcastInput, now: Date): Promise<BroadcastView> {
    await this.assertOn(actor);
    const kind = input.audience.kind;
    if (!broadcastAudienceAllowed(input.subjectType, kind)) {
      throw badAudience(input.subjectType, kind);
    }
    const source = this.sourceFor(input.subjectType);
    const subject = await source.describe(input.subjectId);
    if (subject === null) throw broadcastNotFound();
    if (!(await source.mayBroadcast(actor.userId, input.subjectId))) throw broadcastNotPermitted();

    const context = configContextOf(actor);
    const [titleMax, bodyMax] = await Promise.all([
      this.config.get('broadcast.title_max_length', context),
      this.config.get('broadcast.body_max_length', context),
    ]);
    const title = input.title.trim();
    const body = input.body.trim();
    const fieldErrors: BroadcastFieldError[] = [];
    if (title.length === 0) {
      fieldErrors.push({
        field: 'title',
        code: 'required',
        message: 'Give the broadcast a title.',
      });
    } else if (title.length > titleMax) {
      fieldErrors.push({
        field: 'title',
        code: 'too_long',
        message: `A title is at most ${String(titleMax)} characters.`,
      });
    }
    if (body.length === 0) {
      fieldErrors.push({ field: 'body', code: 'required', message: 'Write the message.' });
    } else if (body.length > bodyMax) {
      fieldErrors.push({
        field: 'body',
        code: 'too_long',
        message: `A message is at most ${String(bodyMax)} characters.`,
      });
    }

    let customUserIds: string[] | null = null;
    let segmentId: string | null = null;
    let segmentRules: readonly SegmentRule[] | null = null;
    let targeted: number;
    if (input.audience.kind === 'segment') {
      const segments = this.segmentService();
      await segments.assertOn(actor);
      if (input.subjectType === 'event') throw badAudience(input.subjectType, kind);
      const saved = await segments.forSubject(
        input.subjectType,
        input.subjectId,
        input.audience.segmentId,
      );
      segmentId = saved.id;
      segmentRules = saved.rules;
      targeted = (await segments.count(input.subjectType, input.subjectId, saved.rules, now)).count;
    } else if (input.audience.kind === 'custom') {
      const named = [...new Set(input.audience.userIds)].toSorted();
      if (named.length > BROADCAST_CUSTOM_MAX) {
        fieldErrors.push({
          field: 'audience.userIds',
          code: 'too_many',
          message: `A custom segment names at most ${String(BROADCAST_CUSTOM_MAX)} people.`,
        });
      }
      const inPopulation = await source.among(input.subjectId, named);
      const outsiders = named.filter((userId) => !inPopulation.has(userId));
      if (outsiders.length > 0) {
        fieldErrors.push({
          field: 'audience.userIds',
          code: 'not_in_audience',
          message:
            outsiders.length === 1
              ? 'One of the people picked is no longer part of this audience.'
              : `${String(outsiders.length)} of the people picked are no longer part of this audience.`,
        });
      }
      customUserIds = named;
      targeted = named.filter((userId) => userId !== actor.userId).length;
    } else {
      targeted = await source.count(input.subjectId, input.audience.kind);
    }
    if (fieldErrors.length > 0) throw invalidBroadcast(fieldErrors);
    if (targeted === 0) throw emptyAudience();

    // TASK-174 (q1281): a subject's own rules — a Meetup's plan key and its
    // spam guard here, its lifetime cap under the lock below.
    const rules = (await source.subjectRules?.(input.subjectId)) ?? null;
    if (rules?.capability != null) {
      const decision = await this.resolver?.can(actor.entitlement, rules.capability, {
        consume: false,
      });
      if (decision !== undefined && !decision.allowed) {
        throw blastCapability(rules.capability, decision.reason ?? 'plan');
      }
    }
    if (rules?.unanswered != null && rules.unanswered.count > rules.unanswered.max) {
      throw tooManyUnanswered(rules.unanswered.count, rules.unanswered.max);
    }

    const [subjectLimit, senderLimit, senderName] = await Promise.all([
      this.config.get('broadcast.subject_limit', context),
      this.config.get('broadcast.sender_limit', context),
      subject.sentAs === 'platform'
        ? Promise.resolve(PLATFORM_SENDER_NAME)
        : this.senderNameOf(actor.userId),
    ]);

    const row = await this.store.transaction(async (manager) => {
      await this.store.lockForThrottle(actor.userId, input.subjectType, input.subjectId, manager);
      const subjectSent = await this.store.subjectSentSince(
        input.subjectType,
        input.subjectId,
        windowStart(now, subjectLimit),
        manager,
      );
      const bySubject = broadcastThrottleDecision(subjectSent, now, subjectLimit);
      if (!bySubject.allowed) throw broadcastThrottled('subject', bySubject.resetsAt, subjectLimit);
      if (rules?.maxEver != null) {
        const ever = await this.store.subjectSentSince(
          input.subjectType,
          input.subjectId,
          new Date(0),
          manager,
        );
        if (ever.length >= rules.maxEver) throw blastLimit(rules.maxEver);
      }
      const senderSent = await this.store.senderSentSince(
        actor.userId,
        windowStart(now, senderLimit),
        manager,
      );
      const bySender = broadcastThrottleDecision(senderSent, now, senderLimit);
      if (!bySender.allowed) throw broadcastThrottled('sender', bySender.resetsAt, senderLimit);

      return this.store.insert(
        {
          subjectType: input.subjectType,
          subjectId: input.subjectId,
          subjectName: subject.name,
          senderUserId: actor.userId,
          senderName,
          audienceKind: kind,
          customUserIds,
          segmentId,
          segmentRules,
          title,
          body,
          targetedCount: targeted,
        },
        now,
        manager,
      );
    });

    // After commit, so a rolled-back send never fans out.
    await this.queues.add<BroadcastFanoutJob>(
      BROADCAST_QUEUE,
      BROADCAST_FANOUT_JOB,
      { broadcastId: row.id, cursor: null, page: 0 },
      { idempotencyKey: fanoutKey(row.id, 0) },
    );
    const [view] = await this.views([row]);
    return view as BroadcastView;
  }

  /* -------------------------------------------------------------- fan-out */

  /**
   * One page of a broadcast's fan-out. Idempotent: the recipients' primary
   * key ignores a person recorded before, and the trigger's idempotency key is
   * the page, so a redelivered page records nobody twice and sends one
   * notification job.
   */
  async fanOutPage(job: BroadcastFanoutJob, now: Date): Promise<FanOutResult> {
    const row = await this.store.findById(job.broadcastId);
    if (row === undefined || row.status === 'sent' || row.status === 'failed') {
      return { addressed: 0, next: null };
    }
    const source = this.sourceFor(row.subjectType);
    const pageSize = await this.config.get('broadcast.page_size');
    let page: BroadcastAudiencePage;
    if (row.customUserIds !== null) {
      page = await this.customPage(source, row, job.cursor, pageSize);
    } else if (row.segmentRules !== null) {
      page = await this.segmentPage(source, row, row.segmentRules, job.cursor, pageSize, now);
    } else {
      page = await source.page(
        row.subjectId,
        row.audienceKind as BroadcastRuleAudience,
        job.cursor,
        pageSize,
      );
    }

    const recipients = page.userIds.filter((userId) => userId !== row.senderUserId);
    const live = await this.store.transaction(async (manager) => {
      const locked = await this.store.lockById(row.id, manager);
      if (locked === undefined || locked.status === 'sent' || locked.status === 'failed') {
        return false;
      }
      await this.store.addRecipients(row.id, recipients, job.page, manager);
      await this.store.markPageSent(row.id, job.page, manager);
      return true;
    });
    // Finished by another worker between the read and the lock.
    if (!live) return { addressed: 0, next: null };

    // TASK-174 (q1281): people without an account, by email, with the bare link.
    const contacts = page.contacts ?? [];
    if (contacts.length > 0) {
      await this.notifications.trigger({
        templateKey: BROADCAST_CONTACT_TEMPLATE_KEY,
        recipients: contacts.map((contact) => ({
          email: contact.email,
          displayName: contact.displayName,
        })),
        variables: {
          senderName: row.senderName,
          subjectName: row.subjectName,
          title: row.title,
          body: row.body,
          link: contacts[0]?.link ?? '',
        },
        idempotencyKey: `${fanoutKey(row.id, job.page)}:contacts`,
        correlationId: row.id,
      });
    }

    if (recipients.length > 0) {
      await this.notifications.trigger({
        templateKey: BROADCAST_TEMPLATE_KEY,
        recipients: recipients.map((userId) => ({ userId })),
        variables: {
          senderName: row.senderName,
          subjectName: row.subjectName,
          title: row.title,
          body: row.body,
          broadcastId: row.id,
        },
        idempotencyKey: fanoutKey(row.id, job.page),
        correlationId: row.id,
      });
    }

    if (page.nextCursor === null) {
      await this.store.complete(row.id, 'sent', now);
      return { addressed: recipients.length + contacts.length, next: null };
    }
    return {
      addressed: recipients.length + contacts.length,
      next: { broadcastId: row.id, cursor: page.nextCursor, page: job.page + 1 },
    };
  }

  /** A page that ran out of retries: the broadcast stops, and says so. */
  async markFailed(broadcastId: string, now: Date): Promise<void> {
    await this.store.complete(broadcastId, 'failed', now);
  }

  /* -------------------------------------------------------------- helpers */

  /**
   * A custom segment's page: the frozen, sorted list sliced after the cursor,
   * then asked of the owner again — somebody who has left since the send is
   * not messaged, the rule every other audience follows by being read now.
   */
  private async customPage(
    source: BroadcastAudienceSource,
    row: BroadcastRecord,
    cursor: string | null,
    limit: number,
  ): Promise<{ userIds: string[]; nextCursor: string | null }> {
    const all = row.customUserIds ?? [];
    const start = cursor === null ? 0 : all.findIndex((userId) => userId > cursor);
    const slice = start === -1 ? [] : all.slice(start, start + limit);
    const still = await source.among(row.subjectId, slice);
    const done = start === -1 || start + limit >= all.length;
    return {
      userIds: slice.filter((userId) => still.has(userId)),
      nextCursor: done ? null : (slice.at(-1) ?? null),
    };
  }

  /**
   * A campaign's page: a page of the subject's members, narrowed by the rules
   * it was sent with, asked as they are now.
   */
  private async segmentPage(
    source: BroadcastAudienceSource,
    row: BroadcastRecord,
    rules: readonly SegmentRule[],
    cursor: string | null,
    limit: number,
    now: Date,
  ): Promise<{ userIds: string[]; nextCursor: string | null }> {
    if (row.subjectType === 'event') throw new Error('An event has no saved segments.');
    const members = await source.page(row.subjectId, 'members', cursor, limit);
    const userIds = await this.segmentService().matching(
      row.subjectType,
      row.subjectId,
      rules,
      members.userIds,
      now,
    );
    return { userIds, nextCursor: members.nextCursor };
  }

  /** Every composition root that sends also provides it (`BroadcastModule`). */
  private segmentService(): SegmentService {
    if (this.segments === undefined) throw broadcastNotFound();
    return this.segments;
  }

  private ruleAudience(
    subjectType: BroadcastSubjectType,
    audience: BroadcastAudienceKind,
  ): BroadcastRuleAudience {
    // A custom segment is a list of people the organizer already holds; there
    // is nothing to count or export about it. A saved segment is counted by
    // its own route (`/broadcast-segments/:id/count`).
    if (
      audience === 'custom' ||
      audience === 'segment' ||
      !broadcastAudienceAllowed(subjectType, audience)
    ) {
      throw badAudience(subjectType, audience);
    }
    return audience;
  }

  private sourceFor(subjectType: BroadcastSubjectType): BroadcastAudienceSource {
    try {
      return this.registry.sourceFor(subjectType);
    } catch (error) {
      if (error instanceof UnknownBroadcastSubjectError) throw broadcastNotFound();
      throw error;
    }
  }

  /** The subject exists and the owner's rule lets this account broadcast to it. */
  private async authorised(
    actor: BroadcastActor,
    subjectType: BroadcastSubjectType,
    subjectId: string,
  ): Promise<BroadcastAudienceSource> {
    const source = this.sourceFor(subjectType);
    if ((await source.describe(subjectId)) === null) throw broadcastNotFound();
    if (!(await source.mayBroadcast(actor.userId, subjectId))) throw broadcastNotPermitted();
    return source;
  }

  private async mayBroadcast(
    userId: string,
    subjectType: BroadcastSubjectType,
    subjectId: string,
  ): Promise<boolean> {
    try {
      return await this.registry.sourceFor(subjectType).mayBroadcast(userId, subjectId);
    } catch (error) {
      if (error instanceof UnknownBroadcastSubjectError) return false;
      throw error;
    }
  }

  private async views(rows: readonly BroadcastRecord[]): Promise<BroadcastView[]> {
    const tracking = await this.store.trackingFor(rows);
    return rows.map((row) => ({
      id: row.id,
      subjectType: row.subjectType,
      subjectId: row.subjectId,
      senderUserId: row.senderUserId,
      audience: row.audienceKind,
      title: row.title,
      body: row.body,
      status: row.status,
      createdAt: row.createdAt.toISOString(),
      completedAt: row.completedAt?.toISOString() ?? null,
      tracking: tracking.get(row.id) ?? {
        targeted: row.targetedCount,
        notified: 0,
        inboxDelivered: 0,
        inboxRead: 0,
        opened: 0,
      },
    }));
  }

  /** Every failure resolves the flag off — `FlagsService`'s own posture. */
  private async assertOn(actor: BroadcastActor): Promise<void> {
    let on = false;
    try {
      on = await this.flags.isOn('organizer_broadcasts', flagContextOf(actor));
    } catch (error) {
      this.logger.warn(`could not resolve organizer_broadcasts: ${messageOf(error)}`);
    }
    if (!on) throw broadcastsOff();
  }

  private async senderNameOf(userId: string): Promise<string> {
    if (this.names === undefined) return UNNAMED_SENDER;
    try {
      return (await this.names.displayNamesOf([userId])).get(userId) ?? UNNAMED_SENDER;
    } catch (error) {
      this.logger.warn(`could not read a sender's name: ${messageOf(error)}`);
      return UNNAMED_SENDER;
    }
  }

  private async displayNames(userIds: readonly string[]): Promise<ReadonlyMap<string, string>> {
    if (this.names === undefined) return new Map();
    return this.names.displayNamesOf(userIds);
  }
}

/** The earliest instant a window of `limit` can still contain. */
function windowStart(now: Date, limit: BroadcastWindowLimit): Date {
  return new Date(now.getTime() - limit.windowHours * 3_600_000);
}
