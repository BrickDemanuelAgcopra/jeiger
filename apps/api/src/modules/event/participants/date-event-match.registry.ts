/**
 * `date_event.require_match` — who may be invited to a Date Event (PDD §21,
 * PRD §12.1 question 1; P61 · TASK-061, ADR-069).
 *
 * > "Date Event invitees must already be a match while Date Mode is on"
 *
 * Date Mode is already a precondition of `event.create.date` (the `can()` mode
 * step), so the rule reduces to one question: **are the organizer and this
 * invitee a match?** Matches are the dating module's (P67), which this module
 * may not read. So this is the contributor pattern `EventAttendanceRegistry`
 * uses, with the opposite failure rule — the owner of matches registers
 * `isMatch` in its own `onModuleInit`, and this module asks.
 *
 * ## It fails closed, everywhere it can
 *
 * PDD §19 lists this default as the mitigation for "safety of Date Events with
 * non-matched invitees", so an answer nobody can give is a refusal, the rule
 * `ModeEligibilityRegistry` follows ("a hook that cannot answer denies"):
 *
 * - the rule is on and the invitee is **not an account** → `not_an_account`;
 * - the rule is on and **nothing is registered** → `no_match_check`. That is
 *   every deployment until P67, decided with the product owner: Date Events
 *   are invitable only once an administrator turns the rule off
 *   (PRD §12 q346);
 * - a check **says no or throws** → `not_a_match`. Every registered check must
 *   agree, so a second source can only narrow the answer.
 *
 * The config row is read at the global scope (the key is catalogued `global`).
 * A config outage is the one failure that propagates rather than refuses: it
 * is `ConfigStore`'s to answer, and it already serves the catalogued default.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { DateEventInviteeRefusal } from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';

export interface DateEventMatchCheck {
  /** A name for the log line and the duplicate check — `dating`. */
  readonly name: string;
  /** Whether these two accounts are a match. */
  isMatch(organizerUserId: string, inviteeUserId: string): Promise<boolean>;
  /**
   * P69 · *Suggest a Date*. The other person on `matchId` when `userId` holds a
   * seat in it and it is **active**, else `null`. Optional — the P50 rule, one
   * more answer from the owner rather than a second registry.
   */
  activeCounterpartOf?(userId: string, matchId: string): Promise<string | null>;
}

export type DateEventInviteeDecision =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly reason: DateEventInviteeRefusal };

@Injectable()
export class DateEventMatchRegistry {
  private readonly logger = new Logger(DateEventMatchRegistry.name);
  private readonly checks = new Map<string, DateEventMatchCheck>();

  constructor(private readonly config: ConfigStore) {}

  register(check: DateEventMatchCheck): void {
    if (this.checks.has(check.name)) {
      throw new Error(`Date Event match check "${check.name}" is already registered.`);
    }
    this.checks.set(check.name, check);
  }

  /** May `inviteeUserId` (or a person with no account, `null`) be invited by this organizer? */
  async decide(input: {
    readonly organizerUserId: string | null;
    readonly inviteeUserId: string | null;
  }): Promise<DateEventInviteeDecision> {
    if (!(await this.config.get('date_event.require_match', {}))) return { allowed: true };
    if (input.inviteeUserId === null || input.organizerUserId === null) {
      return { allowed: false, reason: 'not_an_account' };
    }
    if (this.checks.size === 0) return { allowed: false, reason: 'no_match_check' };

    const { organizerUserId, inviteeUserId } = input;
    const answers = await Promise.all(
      [...this.checks.values()].map(async (check) => {
        try {
          return await check.isMatch(organizerUserId, inviteeUserId);
        } catch (error) {
          this.logger.error(
            `match check "${check.name}" could not answer; refusing: ` +
              (error instanceof Error ? error.message : String(error)),
          );
          return false;
        }
      }),
    );
    return answers.every(Boolean) ? { allowed: true } : { allowed: false, reason: 'not_a_match' };
  }

  /**
   * P69. The person *Suggest a Date* seeds from `matchId`, or `null`.
   *
   * Fails closed the way {@link decide} does: no check that answers, a check
   * that throws, or two checks that name different people all mean "no such
   * match", because the answer becomes a participant row with an account.
   */
  async counterpartOf(userId: string, matchId: string): Promise<string | null> {
    const answering = [...this.checks.values()].filter(
      (check) => check.activeCounterpartOf !== undefined,
    );
    if (answering.length === 0) return null;

    const answers = await Promise.all(
      answering.map(async (check) => {
        try {
          return (await check.activeCounterpartOf?.(userId, matchId)) ?? null;
        } catch (error) {
          this.logger.error(
            `match check "${check.name}" could not name a counterpart; refusing: ` +
              (error instanceof Error ? error.message : String(error)),
          );
          return null;
        }
      }),
    );
    const [first] = answers;
    if (first === null || first === undefined) return null;
    return answers.every((answer) => answer === first) ? first : null;
  }
}
