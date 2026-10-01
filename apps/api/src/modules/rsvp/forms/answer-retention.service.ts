/**
 * Registration answer retention — feature map §27 row 3's "retention" (P100d ·
 * `NET-1`; ADR-139; PRD §12 q928).
 *
 * `rsvp.answer_retention_days` after an event **ends**, its RSVPs' answers are
 * cleared (`answers_json = '[]'`). The RSVP itself stays — whether somebody came
 * is `RSVP-3`'s record with its own retention — and so does the form, which is
 * the organizer's and not anybody's personal data.
 *
 * ## Why the end, and why it is asked of the event module
 *
 * The RSVP deadline is the only date this module owns, and it can sit weeks
 * before the event; counting from it would empty an organizer's list before the
 * day the answers were collected for. The end is `modules/event`'s, so the
 * sweep finds candidates by its own deadline — an event cannot end before its
 * RSVPs close, so nothing due is missed — and asks `EVENT_RSVPS.factsFor` for
 * each. An event that no longer exists is anchored on the deadline instead.
 *
 * ## Shape
 *
 * Keyset pages over `(closes_at, event_id)`, each due event cleared in one
 * statement; an event not yet due stays a candidate for tomorrow. A run that
 * reaches `ANSWER_RETENTION_MAX_PAGES` enqueues another. With no period set the
 * sweep does nothing — the `rsvp.attendance_retention_days` posture.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';

import { QueueService } from '../../../infra/queue/queue.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { EVENT_RSVPS, type EventRsvpsPort } from '../../event/rsvps/event-rsvps.port.js';
import { RsvpStore } from '../rsvp.store.js';
import { RSVP_QUEUE } from '../waitlist/waitlist-timers.service.js';

export const ANSWER_RETENTION_JOB = 'answer-retention';

/** Candidate events read per page. */
export const ANSWER_RETENTION_PAGE = 200;

/** Pages one run reads before handing the rest to another job. */
export const ANSWER_RETENTION_MAX_PAGES = 50;

export interface AnswerRetentionResult {
  readonly job: typeof ANSWER_RETENTION_JOB;
  readonly acted: boolean;
  /** Events whose answers were cleared. */
  readonly events: number;
  /** RSVP rows whose answers were cleared. */
  readonly rows: number;
  readonly more: boolean;
}

@Injectable()
export class AnswerRetention {
  private readonly logger = new Logger(AnswerRetention.name);

  constructor(
    private readonly store: RsvpStore,
    private readonly config: ConfigStore,
    @Inject(EVENT_RSVPS) private readonly events: EventRsvpsPort,
    private readonly queues: QueueService,
  ) {}

  /** One pass. Public for the fake-clock tests. */
  async sweep(now: Date): Promise<AnswerRetentionResult> {
    const days = await this.retentionDays();
    if (days === null) {
      return { job: ANSWER_RETENTION_JOB, acted: false, events: 0, rows: 0, more: false };
    }
    const before = new Date(now.getTime() - days * 86_400_000);

    let cursor: { closesAt: Date; eventId: string } | undefined;
    let events = 0;
    let rows = 0;
    let pages = 0;
    let more = false;
    // Sequential on purpose: each page's cursor is the last page's final row,
    // and each clear is one statement the pool should not see two hundred of at once.
    for (;;) {
      // oxlint-disable-next-line no-await-in-loop
      const page = await this.store.answerRetentionCandidates(
        before,
        cursor,
        ANSWER_RETENTION_PAGE,
      );
      for (const candidate of page) {
        // oxlint-disable-next-line no-await-in-loop
        if (await this.isDue(candidate.eventId, candidate.closesAt, before)) {
          // oxlint-disable-next-line no-await-in-loop
          const cleared = await this.store.clearAnswers(candidate.eventId);
          if (cleared > 0) events += 1;
          rows += cleared;
        }
      }
      pages += 1;
      const last = page.at(-1);
      if (page.length < ANSWER_RETENTION_PAGE || last === undefined) break;
      cursor = last;
      if (pages >= ANSWER_RETENTION_MAX_PAGES) {
        more = true;
        break;
      }
    }

    if (more) await this.queues.add(RSVP_QUEUE, ANSWER_RETENTION_JOB, { sweep: true });
    this.logger.log(
      `answer retention: ${rows} RSVP(s) on ${events} event(s) ended before ` +
        `${before.toISOString()}` +
        (more ? '; another pass enqueued' : ''),
    );
    return { job: ANSWER_RETENTION_JOB, acted: rows > 0, events, rows, more };
  }

  /** Whether the event ended (or, with no event left, its RSVPs closed) before the cut-off. */
  private async isDue(eventId: string, closesAt: Date, before: Date): Promise<boolean> {
    const facts = await this.events.factsFor(eventId);
    if (facts === undefined) return closesAt.getTime() < before.getTime();
    if (facts.startsAt === null) return closesAt.getTime() < before.getTime();
    const ends = facts.startsAt.getTime() + (facts.durationMin ?? 0) * 60_000;
    return ends < before.getTime();
  }

  /** The configured period, or `null` — the store refuses an undefaulted key with no row. */
  private async retentionDays(): Promise<number | null> {
    try {
      return await this.config.get('rsvp.answer_retention_days');
    } catch {
      return null;
    }
  }
}
