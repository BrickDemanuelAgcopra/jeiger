/**
 * The guest experience survey — `REV-3` (P85d; feature map §16 row 8; ADR-102).
 *
 * Four things happen here and nothing else does:
 *
 * 1. **Sending.** A delayed job, `survey.delay_minutes` after the host closed
 *    the table, re-reads the visit, asks the flag, opens the guest's sealed
 *    contact, mints a token and stores **only its hash**, on the row that makes
 *    it meaningful — and hands the token itself to the announcer only once that
 *    row exists (the ADR-054/P46 recipe). One statement rather than a
 *    transaction, because `reservation_id` is UNIQUE and that is the whole of
 *    the concurrency rule: a redelivery inserts nothing.
 * 2. **Reading, by the link.** The token is the whole credential and reading
 *    never spends it: a guest who follows their link twice sees the survey
 *    twice. `?t=` is the one query parameter already in `SENSITIVE_KEYS`.
 * 3. **Answering.** Under the survey's row lock, re-checking status *and*
 *    expiry, so two submits end as one 200 and one 409 (P47's rule).
 * 4. **The venue's dashboard.** Figures recomputed from the rows by a pure
 *    contracts function, and the written paragraph if a model produced one.
 *
 * ## The flag is asked where it decides something
 *
 * `guest_survey` is asked when a survey is **sent** and when the venue
 * **reads** its dashboard. It is deliberately **not** asked on the guest's own
 * routes: turning the capability off must stop new sends, not strand somebody
 * holding a link they were texted an hour ago (P83a's rule — "turning a
 * category off must stop new content, not hide what people already wrote").
 *
 * ## Nothing here is gated by a plan
 *
 * §29's matrix sells no tier of a survey, so there is no `@Requires()` anywhere
 * in this feature and no feature key was invented for it: a key no plan grants
 * refuses **every** account at `can()`'s `plan` step rather than gating
 * anything (P83a, q543). What the dashboard does ask is
 * `permission.reservation.manage` at the business, which is who works the book.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  GuestSurveyAnswerSchema,
  GuestSurveyTemplateSchema,
  canTransitionGuestSurvey,
  summariseSurveys,
  surveyFiguresToWire,
  validateSurveyAnswer,
  type BusinessSurveyDashboard,
  type BusinessSurveyResponse,
  type GuestSurveyTemplate,
  type GuestSurveyView,
  type SurveyResponseFacts,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { CONTACT_VAULT, type ContactVault } from '../../identity/crypto/contact-vault.port.js';
import {
  hashBearerToken,
  looksLikeBearerToken,
  mintBearerToken,
} from '../../../common/bearer-token.js';
import { openGuestContact } from '../guest-contact.js';
import { GuestSurveyRow, ReservationRow } from '../entities/restaurant.entities.js';
import { RestaurantAnnouncer, type GuestContact } from '../restaurant.announcer.js';
import { RestaurantCapabilities } from '../restaurant-capabilities.service.js';
import { RestaurantRejectedError } from '../restaurant.errors.js';
import { RestaurantStore } from '../restaurant.store.js';
import { RestaurantTimers } from '../restaurant-timers.service.js';
import { SurveyAnalyser } from './survey-analyser.service.js';
import { SurveyStore, sentimentScoreOf } from './survey.store.js';
import type { SurveyAnalyseJob, SurveySendJob } from '../restaurant.jobs.js';

const MS_PER_MINUTE = 60_000;
const MS_PER_HOUR = 3_600_000;
const MS_PER_DAY = 86_400_000;

/** Why a send did nothing. Every one of them is an ordinary outcome, not a failure. */
export type SurveySendOutcome =
  'sent' | 'stale' | 'missing' | 'disabled' | 'no_contact' | 'already' | 'nothing_to_ask';

export type SurveyAnalysisOutcome = 'analysed' | 'stale' | 'missing';

/** The dashboard reads at most this many answered surveys for its figures. */
const FIGURE_LIMIT = 2_000;

function notFound(): RestaurantRejectedError {
  return new RestaurantRejectedError('not_found', 'This survey link is not valid.');
}

@Injectable()
export class SurveyService {
  private readonly logger = new Logger(SurveyService.name);

  constructor(
    private readonly store: SurveyStore,
    private readonly restaurants: RestaurantStore,
    private readonly capabilities: RestaurantCapabilities,
    private readonly announcer: RestaurantAnnouncer,
    private readonly analyser: SurveyAnalyser,
    private readonly timers: RestaurantTimers,
    private readonly config: ConfigStore,
    @Inject(CONTACT_VAULT) private readonly vault: ContactVault,
  ) {}

  /* =================================================================== send */

  /**
   * The delayed job fell due: ask this guest how their visit was.
   *
   * Every precondition is re-checked here rather than at the host action,
   * because an hour or two passes in between and the flag, the plan, the
   * template and the row can all move. The job carries the `closed_at` it was
   * scheduled for and a row that no longer says that instant is stale — the
   * rule every delayed job in this module follows (P47).
   */
  async send(job: SurveySendJob, now = new Date()): Promise<SurveySendOutcome> {
    const reservation = await this.restaurants.findReservation(job.reservationId);
    if (reservation === null) return 'missing';
    if (
      reservation.status !== 'completed' ||
      reservation.closedAt?.toISOString() !== job.closedAt
    ) {
      return 'stale';
    }

    const facts = await this.capabilities.facts(reservation.businessId);
    const on = await this.capabilities.surveyFlagOn(
      facts?.country === null || facts?.country === undefined ? {} : { country: facts.country },
    );
    if (!on) return 'disabled';

    const template = await this.templateFor(facts?.country ?? null);
    // A template that asks nothing is an operator saying "do not ask". Sending
    // an empty survey would be worse than sending none.
    if (template.aspects.length === 0 && !template.askNps && template.questions.length === 0) {
      return 'nothing_to_ask';
    }

    const contact = this.contactOf(reservation);
    if (contact.phone === null && contact.email === null) {
      /*
       * Deliberately not `{ userId }` alone. The template has no push or inbox
       * channel — the link is the credential — so an account with no address on
       * this booking would be enqueued and refused `no_address` (q247). Saying
       * so here is what makes the refusal visible instead of a silent log line
       * in the notification engine.
       */
      return 'no_contact';
    }

    const expiryHours = await this.config.get('survey.expiry_hours');
    const token = mintBearerToken();
    const row = await this.store.insertSurvey({
      businessId: reservation.businessId,
      reservationId: reservation.id,
      userId: reservation.userId,
      tokenHash: token.hash,
      template,
      sentAt: now,
      expiresAt: new Date(now.getTime() + expiryHours * MS_PER_HOUR),
    });
    // A redelivery: the row is already there and its token is the one that was
    // texted. The token minted a moment ago was never stored and never leaves.
    if (row === null) return 'already';

    try {
      await this.announcer.surveyInvite(
        reservation,
        row.id,
        facts?.name ?? 'The restaurant',
        contact,
        token.token,
      );
    } catch (error) {
      /*
       * The one notice in this module that is **not** best-effort, because here
       * the message *is* the act: a row holding a link nobody will ever be given
       * is a survey that silently never happened. Nobody holds this token yet,
       * so undoing the row is the same as never having written it — and the
       * job's retry then starts clean instead of answering `already` for ever.
       */
      await this.store.deleteSurvey(row.id);
      this.logger.error(
        `could not send the guest survey for reservation ${reservation.id}; it will be retried: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      throw error;
    }
    return 'sent';
  }

  /* =================================================================== read */

  /** What the page behind the link shows. Reading never spends the link. */
  async viewByToken(token: unknown, now = new Date()): Promise<GuestSurveyView> {
    const row = await this.byToken(token);
    const reservation = await this.restaurants.findReservation(row.reservationId);
    if (reservation === null) throw notFound();
    const facts = await this.capabilities.facts(row.businessId);
    return {
      businessName: facts?.name ?? 'The restaurant',
      visitedAt: reservation.startsAt.toISOString(),
      partySize: reservation.partySize,
      // Said plainly rather than left to be inferred from the date: a guest who
      // opens a link after it lapsed is told so instead of filling in a form
      // that will be refused.
      status: row.status === 'sent' && this.hasLapsed(row, now) ? 'expired' : row.status,
      expiresAt: row.expiresAt.toISOString(),
      template: row.template,
      answeredAt: row.answeredAt?.toISOString() ?? null,
    };
  }

  /* ================================================================= answer */

  /**
   * Record the answer, once.
   *
   * The body is checked twice and the second check is the one that matters: the
   * wire schema bounds every value, and `validateSurveyAnswer` checks it against
   * **the template this survey was sent with** — so a question retired from the
   * library this morning is still answerable by somebody holding last week's
   * link, and an aspect added this morning is refused on it.
   */
  async answerByToken(token: unknown, body: unknown, now = new Date()): Promise<GuestSurveyView> {
    const found = await this.byToken(token);
    const answer = GuestSurveyAnswerSchema.safeParse(body);
    if (!answer.success) {
      const issue = answer.error.issues[0];
      throw new RestaurantRejectedError('invalid', issue?.message ?? 'Invalid answer.', {
        field: issue === undefined ? null : issue.path.map(String).join('.'),
      });
    }

    const errors = validateSurveyAnswer(found.template, answer.data);
    if (errors.length > 0) {
      throw new RestaurantRejectedError('invalid', errors[0]?.message ?? 'Invalid answer.', {
        fieldErrors: errors,
      });
    }

    /*
     * The refusal is **returned, not thrown**, because settling a lapsed link
     * writes a row — and a throw from inside the transaction would roll that
     * write back with it (the P58 rule, which `ReservationService.confirm`
     * learned about a lapsed hold). It is raised after the commit.
     */
    const outcome = await this.store.transaction(async (manager) => {
      const locked = await this.store.lockSurvey(found.id, manager);
      if (locked === null) throw notFound();
      if (locked.status === 'answered') return 'survey_answered' as const;
      // Expiry is checked **before** the transition, or a lapsed link would be
      // refused with "already answered", which is untrue and unhelpful. A link
      // found lapsed here is settled, so the sweep has one fewer to do.
      if (locked.status === 'expired' || this.hasLapsed(locked, now)) {
        if (canTransitionGuestSurvey(locked.status, 'expired')) {
          await this.store.markExpired(locked.id, manager);
        }
        return 'survey_expired' as const;
      }
      await this.store.recordAnswer(
        locked.id,
        {
          ratings: answer.data.ratings,
          nps: answer.data.nps,
          answers: answer.data.answers,
          comment:
            answer.data.comment === null || answer.data.comment.length === 0
              ? null
              : answer.data.comment,
          answeredAt: now,
        },
        manager,
      );
      return locked.id;
    });

    if (outcome === 'survey_answered') {
      throw new RestaurantRejectedError(
        'survey_answered',
        'This survey has already been answered. Thank you.',
      );
    }
    if (outcome === 'survey_expired') {
      throw new RestaurantRejectedError(
        'survey_expired',
        'This survey link has expired. Thank you all the same.',
      );
    }

    // After commit, best-effort: a survey whose analysis could not be queued is
    // still an answered survey, and the dashboard counts it `unscored`.
    await this.timers.scheduleSurveyAnalysis(outcome);
    return this.viewByToken(token, now);
  }

  /* =============================================================== analysis */

  /**
   * Label the comment, then refresh the venue's paragraph if it is due.
   *
   * Two model calls at most, both optional, both degrading to nothing. The
   * summary is the expensive one, so `survey.summary_min_interval_minutes`
   * bounds how often it may be rebuilt however many answers arrive — the answer
   * asks, the interval decides.
   */
  async analyse(job: SurveyAnalyseJob, now = new Date()): Promise<SurveyAnalysisOutcome> {
    const row = await this.store.findSurvey(job.surveyId);
    if (row === null) return 'missing';
    if (row.status !== 'answered') return 'stale';

    if (row.analysedAt === null && row.comment !== null) {
      const reading = await this.analyser.sentimentOf(row.comment);
      await this.store.recordSentiment(row.id, {
        sentiment: reading?.sentiment ?? null,
        score: reading?.score ?? null,
        analysedAt: now,
      });
    }

    await this.refreshSummary(row.businessId, now);
    return 'analysed';
  }

  /**
   * Rebuild the venue's written summary, if it is due and there is enough to
   * summarise.
   *
   * Under the venue's **summary** lock, never the room's: a model call must not
   * block a table being seated. The due check is re-read inside the lock, so
   * ten answers arriving together produce one paragraph.
   */
  private async refreshSummary(businessId: string, now: Date): Promise<void> {
    const [windowDays, minResponses, minIntervalMinutes] = await Promise.all([
      this.config.get('survey.summary_window_days'),
      this.config.get('survey.summary_min_responses'),
      this.config.get('survey.summary_min_interval_minutes'),
    ]);

    const due = await this.store.transaction(async (manager) => {
      await this.store.lockSurveySummary(businessId, manager);
      const existing = await this.store.summaryOf(businessId, manager);
      if (existing === null) return true;
      return now.getTime() - existing.computedAt.getTime() >= minIntervalMinutes * MS_PER_MINUTE;
    });
    if (!due) return;

    const since = new Date(now.getTime() - windowDays * MS_PER_DAY);
    const rows = await this.store.answeredSince(businessId, since, FIGURE_LIMIT);
    if (rows.length < minResponses) return;

    const template = await this.templateFor(
      (await this.capabilities.facts(businessId))?.country ?? null,
    );
    const figures = summariseSurveys(template, rows.map(factsOf));
    const comments = rows
      .map((row) => row.comment)
      .filter((comment): comment is string => comment !== null);
    const reading = await this.analyser.summaryOf(figures, comments);

    await this.store.transaction(async (manager) => {
      await this.store.lockSurveySummary(businessId, manager);
      await this.store.putSummary(
        {
          businessId,
          windowDays,
          responses: rows.length,
          summary: reading?.summary ?? null,
          promptKey: reading?.promptKey ?? null,
          promptVersion: reading?.promptVersion ?? null,
          computedAt: now,
        },
        manager,
      );
    });
  }

  /* ============================================================== dashboard */

  /** The venue's list of surveys, newest first. */
  async listForBusiness(
    businessId: string,
    page: { readonly limit: number; readonly offset: number },
    answeredOnly: boolean,
  ): Promise<{ items: BusinessSurveyResponse[]; total: number }> {
    await this.requireSurveys(businessId);
    const result = await this.store.listSurveys(businessId, page, answeredOnly);
    const reservations = await this.restaurants.reservationsByIds(
      result.items.map((row) => row.reservationId),
    );
    return {
      items: result.items.map((row) =>
        toBusinessResponse(row, reservations.get(row.reservationId)),
      ),
      total: result.total,
    };
  }

  /** Every figure, and the paragraph if there is a current one. */
  async dashboardFor(businessId: string, now = new Date()): Promise<BusinessSurveyDashboard> {
    await this.requireSurveys(businessId);
    const facts = await this.capabilities.facts(businessId);
    const [windowDays, template] = await Promise.all([
      this.config.get('survey.summary_window_days'),
      this.templateFor(facts?.country ?? null),
    ]);
    const since = new Date(now.getTime() - windowDays * MS_PER_DAY);
    const [rows, sent, summary] = await Promise.all([
      this.store.answeredSince(businessId, since, FIGURE_LIMIT),
      this.store.sentSince(businessId, since),
      this.store.summaryOf(businessId),
    ]);
    /*
     * A paragraph written about comments that have since left the window is
     * worse than no paragraph: it reads as current and is not. So it is dropped
     * rather than shown with a caveat nobody would notice.
     */
    const current =
      summary !== null && now.getTime() - summary.computedAt.getTime() <= windowDays * MS_PER_DAY
        ? summary
        : null;
    return {
      windowDays,
      sent,
      figures: surveyFiguresToWire(summariseSurveys(template, rows.map(factsOf))),
      summary: current?.summary ?? null,
      summaryComputedAt: current?.computedAt.toISOString() ?? null,
      template,
    };
  }

  /* ================================================================== sweep */

  /** Marks lapsed links expired. Bookkeeping: a lapsed link is already refused. */
  async expireLapsedSurveys(now: Date, batchSize: number): Promise<number> {
    const ids = await this.store.lapsedSurveys(now, batchSize);
    let expired = 0;
    for (const id of ids) {
      // oxlint-disable-next-line no-await-in-loop -- one short transaction each, a batch at a time.
      const moved = await this.store.transaction(async (manager) => {
        const locked = await this.store.lockSurvey(id, manager);
        if (locked === null || locked.status !== 'sent') return false;
        if (locked.expiresAt.getTime() > now.getTime()) return false;
        await this.store.markExpired(locked.id, manager);
        return true;
      });
      if (moved) expired += 1;
    }
    return expired;
  }

  /* ================================================================ private */

  /**
   * The link's row, or the same 404 for a forged token, an unknown one and one
   * whose shape is not a minted token's. The shape is checked first so a guess
   * costs no database read.
   */
  private async byToken(token: unknown): Promise<GuestSurveyRow> {
    if (!looksLikeBearerToken(token)) throw notFound();
    const row = await this.store.findByTokenHash(hashBearerToken(token));
    if (row === null) throw notFound();
    return row;
  }

  private hasLapsed(row: GuestSurveyRow, now: Date): boolean {
    return now.getTime() > row.expiresAt.getTime();
  }

  /**
   * P101b: whether surveys run for this venue's market — the dashboard's own
   * gate, answered rather than thrown, for the multi-location figures.
   */
  async availableFor(businessId: string): Promise<boolean> {
    try {
      await this.requireSurveys(businessId);
      return true;
    } catch (error) {
      if (error instanceof RestaurantRejectedError) return false;
      throw error;
    }
  }

  /** The template for this venue's market, or the catalogued default. */
  async templateFor(country: string | null): Promise<GuestSurveyTemplate> {
    const value = await this.config.get(
      'survey.template',
      country === null ? undefined : { region: country },
    );
    // Parsed rather than cast: the column is `jsonb` and a row written before a
    // question kind existed must not reach a dashboard half-shaped.
    const parsed = GuestSurveyTemplateSchema.safeParse(value);
    if (parsed.success) return parsed.data;
    this.logger.error('survey.template did not parse; asking nothing until it is fixed.');
    return { aspects: [], askNps: false, questions: [] };
  }

  /** The venue's dashboard is readable only while the capability is on. */
  private async requireSurveys(businessId: string): Promise<void> {
    const facts = await this.capabilities.facts(businessId);
    const on = await this.capabilities.surveyFlagOn(
      facts?.country === null || facts?.country === undefined ? {} : { country: facts.country },
    );
    if (!on) {
      throw new RestaurantRejectedError(
        'disabled',
        'Guest experience surveys are not available here.',
      );
    }
  }

  /** The guest's own contact for this booking — the reservation's, never a copy. */
  private contactOf(row: ReservationRow): GuestContact {
    return openGuestContact(this.vault, row, this.logger);
  }
}

/** The arithmetic's view of one answered survey. */
export function factsOf(row: GuestSurveyRow): SurveyResponseFacts {
  return {
    ratings: row.ratings,
    nps: row.nps,
    answers: row.answers,
    sentiment: row.sentiment,
    hasComment: row.comment !== null && row.comment.length > 0,
  };
}

/**
 * One response as the venue's dashboard lists it.
 *
 * It carries the booking's own code, date and guest name — which the venue
 * already holds on the reservation and used to seat the party. Making the
 * answers anonymous here would be theatre, because the same screen links to the
 * booking; PRD §12 q626 records the question of whether an anonymous mode
 * should be offered instead.
 */
function toBusinessResponse(
  row: GuestSurveyRow,
  reservation: ReservationRow | undefined,
): BusinessSurveyResponse {
  return {
    id: row.id,
    reservationId: row.reservationId,
    reservationCode: reservation?.code ?? '',
    guestName: reservation?.guestName ?? null,
    visitedAt: (reservation?.startsAt ?? row.sentAt).toISOString(),
    partySize: reservation?.partySize ?? 1,
    status: row.status,
    sentAt: row.sentAt.toISOString(),
    answeredAt: row.answeredAt?.toISOString() ?? null,
    ratings: row.ratings,
    nps: row.nps,
    answers: row.answers,
    comment: row.comment,
    sentiment: row.sentiment,
  };
}

/** Exported for the dashboard's own tests; the score is never compared as a string. */
export { sentimentScoreOf };
