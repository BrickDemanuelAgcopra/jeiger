/**
 * Snooze Mode and Incognito Mode (P71 · `DATE-7`; feature map §15 "Snooze Mode
 * (24h/72h/1wk/indefinite, keep chats, Away status)", "Incognito Mode
 * (premium)"; PRD §12 q424–q427; ADR-079).
 *
 * ## Snooze
 *
 * `PUT /me/dating/snooze` behind the `snooze_mode` flag, for one of
 * `snooze.durations` (nothing else is accepted — the catalogue is the rule),
 * with an optional Away status from the `snooze_statuses` catalogue. Its
 * effects, all after commit:
 *
 * - **feed exclusion** — `dating.visibility_changed` reindexes the document
 *   (`searchable: false` via the `'snooze'` contributor), and the candidate
 *   engine and Discover filter at read time meanwhile;
 * - **timer exclusion** — `MatchService.pauseFor(…, 'snooze')` pauses every
 *   running first-move window whatever `dating.mode_off_effects` says;
 * - **keep chats** — a snooze pause leaves the chat writable (the chat gate);
 * - **Away status** — the match projection shows the other person
 *   `counterpartAway`.
 *
 * Ending it early (`DELETE`, never gated — the way back is not a feature) or
 * reaching `snooze_until` (the `snooze-end` job, which carries the instant and
 * re-checks it under the row lock) clears the row and asks `resumeFor`, which
 * resumes only matches whose two people are both in Date Mode and unsnoozed.
 *
 * ## Incognito
 *
 * `PUT /me/dating/incognito` carries `@Requires('dating.incognito')`;
 * `DELETE` is ungated for the same reason. The engine decides per viewer who
 * may see an incognito dater (people they liked). A plan that lapses turns it
 * off: `subscription.changed` asks `can()` at once and again after the
 * entitlement cache has expired (`incognito-recheck`), because the cache the
 * resolver reads is invalidated by another listener in no guaranteed order.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  isOfferedSnoozeDuration,
  snoozeActive,
  snoozeEndsAt,
  type DatingVisibility,
  type SnoozeInput,
} from '@jeiger/contracts';

import { QueueService } from '../../../infra/queue/queue.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { EntitlementResolver } from '../../entitlement/can/entitlement-resolver.service.js';
import { FlagsService } from '../../flags/flags.service.js';
import {
  DATING_PROFILES,
  type DatingProfiles,
} from '../../profile/directory/dating-profiles.port.js';
import { CatalogService } from '../../taxonomy/catalogs/catalog.service.js';
import { DatingRejectedError, surfaceOff } from '../dating-errors.js';
import { DatingEvents } from '../dating.events.js';
import { flagContextOf, type DatingActor } from '../dating.types.js';
import {
  DATING_MATCH_QUEUE,
  INCOGNITO_RECHECK_JOB,
  SNOOZE_END_JOB,
  snoozeEndJobKey,
  type IncognitoRecheckJob,
  type SnoozeEndJob,
} from '../matches/match.jobs.js';
import { MatchService } from '../matches/match.service.js';
import { DatingVisibilityStore, type DatingVisibilityState } from './dating-visibility.store.js';

/** Seconds past the entitlement cache's TTL before the re-check asks again. */
const RECHECK_MARGIN_SECONDS = 5;

export type SnoozeLapseOutcome = 'lapsed' | 'skipped_stale';

@Injectable()
export class DatingVisibilityService {
  private readonly logger = new Logger(DatingVisibilityService.name);

  constructor(
    private readonly store: DatingVisibilityStore,
    private readonly matches: MatchService,
    private readonly events: DatingEvents,
    private readonly config: ConfigStore,
    private readonly flags: FlagsService,
    private readonly resolver: EntitlementResolver,
    private readonly catalogs: CatalogService,
    private readonly queues: QueueService,
    @Inject(DATING_PROFILES) private readonly profiles: DatingProfiles,
  ) {}

  /** `GET /me/dating/visibility`. */
  async view(actor: DatingActor, now = new Date()): Promise<DatingVisibility> {
    const [state, durations] = await Promise.all([
      this.store.find(actor.userId),
      this.config.get('snooze.durations'),
    ]);
    return toView(state, durations, now);
  }

  /** `PUT /me/dating/snooze`. A second snooze replaces the first. */
  async snooze(
    actor: DatingActor,
    input: SnoozeInput,
    now = new Date(),
  ): Promise<DatingVisibility> {
    if (!(await this.flagOn(actor))) throw surfaceOff();

    const durations = await this.config.get('snooze.durations');
    if (!isOfferedSnoozeDuration(input.durationHours, durations)) {
      throw invalid('durationHours', 'not_offered', 'Choose one of the offered snooze lengths.');
    }
    const statusKey = input.statusKey ?? null;
    if (statusKey !== null) {
      const statuses = await this.catalogs.items('snooze_statuses');
      if (!statuses.some((item) => item.key === statusKey)) {
        throw invalid('statusKey', 'unknown', 'That status is not available.');
      }
    }

    const until = snoozeEndsAt(now, input.durationHours);
    const state = await this.store.transaction(async (manager) => {
      await this.store.lock(manager, actor.userId);
      await this.store.setSnooze(manager, actor.userId, { at: now, until, statusKey });
      return this.store.lock(manager, actor.userId);
    });

    await this.events.visibilityChanged(actor.userId, 'snoozed');
    await this.bestEffort('pause match timers', () =>
      this.matches.pauseFor(actor.userId, now, 'snooze'),
    );
    if (until !== null) await this.scheduleEnd(actor.userId, until, now);
    return toView(state, durations, now);
  }

  /** `DELETE /me/dating/snooze`. Idempotent; never gated. */
  async unsnooze(actor: DatingActor, now = new Date()): Promise<DatingVisibility> {
    const cleared = await this.store.transaction(async (manager) => {
      const state = await this.store.lock(manager, actor.userId);
      if (state.snoozedAt === null) return false;
      await this.store.clearSnooze(manager, actor.userId);
      return true;
    });
    if (cleared) await this.afterWake(actor.userId, now);
    return this.view(actor, now);
  }

  /**
   * The `snooze-end` job. Stale unless the locked row still ends exactly
   * where the job was scheduled for and that instant has passed.
   */
  async lapse(job: SnoozeEndJob, now = new Date()): Promise<SnoozeLapseOutcome> {
    const cleared = await this.store.transaction(async (manager) => {
      const state = await this.store.lock(manager, job.userId);
      if (
        state.snoozeUntil === null ||
        state.snoozeUntil.toISOString() !== job.until ||
        state.snoozeUntil.getTime() > now.getTime()
      ) {
        return false;
      }
      await this.store.clearSnooze(manager, job.userId);
      return true;
    });
    if (!cleared) return 'skipped_stale';
    await this.afterWake(job.userId, now);
    return 'lapsed';
  }

  /** `PUT` (on, `@Requires('dating.incognito')`) and `DELETE` (off, ungated). */
  async setIncognito(
    actor: DatingActor,
    enabled: boolean,
    now = new Date(),
  ): Promise<DatingVisibility> {
    const changed = await this.store.transaction(async (manager) => {
      const state = await this.store.lock(manager, actor.userId);
      if (state.incognito === enabled) return false;
      await this.store.setIncognito(manager, actor.userId, enabled);
      return true;
    });
    if (changed) {
      await this.events.visibilityChanged(actor.userId, enabled ? 'incognito_on' : 'incognito_off');
    }
    return this.view(actor, now);
  }

  /**
   * `subscription.changed`: ask now, and schedule the same question for when
   * the entitlement cache can no longer answer from before the change.
   */
  async onPlanChanged(userId: string, eventId: string): Promise<void> {
    const state = await this.store.find(userId);
    if (!state.incognito) return;
    await this.recheckIncognito({ userId });
    try {
      const ttl = await this.config.get('entitlement.cache_ttl_seconds');
      const job: IncognitoRecheckJob = { userId };
      await this.queues.add(DATING_MATCH_QUEUE, INCOGNITO_RECHECK_JOB, job, {
        delay: (ttl + RECHECK_MARGIN_SECONDS) * 1_000,
        idempotencyKey: `incognito-recheck:${userId}:${eventId}`,
      });
    } catch (error) {
      this.logger.error(
        `could not schedule the Incognito re-check for ${userId}: ${messageOf(error)}`,
      );
    }
  }

  /** Turn Incognito off when `can('dating.incognito')` no longer allows it. */
  async recheckIncognito(job: IncognitoRecheckJob): Promise<'kept' | 'turned_off' | 'off'> {
    const state = await this.store.find(job.userId);
    if (!state.incognito) return 'off';
    const facts = (await this.profiles.matchFactsOf([job.userId])).get(job.userId);
    const decision = await this.resolver.can(
      {
        userId: job.userId,
        audience: 'consumer',
        ...(facts?.country === null || facts?.country === undefined
          ? {}
          : { country: facts.country }),
      },
      'dating.incognito',
      { consume: false },
    );
    if (decision.allowed) return 'kept';
    const changed = await this.store.transaction(async (manager) => {
      const locked = await this.store.lock(manager, job.userId);
      if (!locked.incognito) return false;
      await this.store.setIncognito(manager, job.userId, false);
      return true;
    });
    if (changed) await this.events.visibilityChanged(job.userId, 'incognito_off');
    return 'turned_off';
  }

  /* ---------------------------------------------------------------- private */

  private async afterWake(userId: string, now: Date): Promise<void> {
    await this.events.visibilityChanged(userId, 'unsnoozed');
    await this.bestEffort('resume match timers', () => this.matches.resumeFor(userId, now));
  }

  private async scheduleEnd(userId: string, until: Date, now: Date): Promise<void> {
    const job: SnoozeEndJob = { userId, until: until.toISOString() };
    try {
      await this.queues.add(DATING_MATCH_QUEUE, SNOOZE_END_JOB, job, {
        delay: Math.max(0, until.getTime() - now.getTime()),
        idempotencyKey: snoozeEndJobKey(job),
      });
    } catch (error) {
      // Reads already treat the snooze as over at `until` (`snoozeActive`);
      // what a lost job costs is a paused timer until the dater wakes by hand.
      this.logger.error(`could not schedule the end of ${userId}'s snooze: ${messageOf(error)}`);
    }
  }

  /** The row is committed; an effect that fails is logged, never the request. */
  private async bestEffort(what: string, effect: () => Promise<unknown>): Promise<void> {
    try {
      await effect();
    } catch (error) {
      this.logger.error(`could not ${what}: ${messageOf(error)}`);
    }
  }

  private async flagOn(actor: DatingActor): Promise<boolean> {
    try {
      return await this.flags.isOn('snooze_mode', flagContextOf(actor));
    } catch {
      return false;
    }
  }
}

/** The dater's own view; a lapsed snooze reads as none before the job runs. */
export function toView(
  state: DatingVisibilityState,
  durations: readonly (number | null)[],
  now: Date,
): DatingVisibility {
  const snoozed =
    state.snoozedAt !== null &&
    snoozeActive({ snoozedAt: state.snoozedAt, snoozeUntil: state.snoozeUntil }, now);
  return {
    snooze:
      snoozed && state.snoozedAt !== null
        ? {
            since: state.snoozedAt.toISOString(),
            until: state.snoozeUntil === null ? null : state.snoozeUntil.toISOString(),
            statusKey: state.snoozeStatusKey,
          }
        : null,
    incognito: state.incognito,
    durations: [...durations],
  };
}

function invalid(field: string, code: string, message: string): DatingRejectedError {
  return new DatingRejectedError('invalid', message, { fieldErrors: [{ field, code, message }] });
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
