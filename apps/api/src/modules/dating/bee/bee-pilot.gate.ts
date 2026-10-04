/**
 * Who is in the Bee pilot — the one question every Bee read and write asks
 * first (P105b · `DATE-7`; ADR-161 §2).
 *
 * **Bee asks nothing of its own about the cohort.** A person is in the pilot
 * when the `bee_pilot` experiment surface gives them the `bee` arm, and that
 * answer already contains the cohort gate: the surface's flag is `bee_pilot`,
 * whose `beta` cohort is the invite list and whose `countries` are the geo
 * rule (ADR-015), and an experiment never widens its flag (ADR-160 §2). A
 * second invite check here would be a second opinion that could disagree.
 *
 * **No running experiment is "not in the pilot".** `null` is the status quo
 * — the People deck — by the experiments' own rule; an administrator who
 * wants the whole cohort on Bee runs the experiment `swipe` 0 / `bee` 10 000
 * (PRD §12 q1083).
 *
 * Two questions, because two different people are asked about:
 *
 * - **the person acting** is asked with `expose()`, from the request's own
 *   context (country from the edge): Bee is being shown to them, so the
 *   exposure is logged — the arm's results count the people who saw it;
 * - **somebody else** (a candidate, the other side of a proposal) is asked
 *   with `assignmentFor()`, which logs nothing, placed by the country on
 *   their profile — the only place there is for somebody not making the
 *   request (P99b's channel rule; q1085). With no country they are out.
 *
 * Every failure is "not in the pilot": the experiments answer `null` on any
 * error, and a throw here answers the same.
 */

import { Injectable, Logger } from '@nestjs/common';

import { ExperimentsService } from '../../flags/experiments/experiments.service.js';
import type { ExperimentsReader } from '../../flags/experiments/experiments.types.js';
import { flagContextOf, type DatingActor } from '../dating.types.js';

/** The arm that is Bee. */
export const BEE_ARM = 'bee';

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

@Injectable()
export class BeePilotGate {
  private readonly logger = new Logger(BeePilotGate.name);
  private readonly experiments: ExperimentsReader;

  constructor(experiments: ExperimentsService) {
    this.experiments = experiments;
  }

  /** Whether Bee is offered to the person making this request — and log that it was shown. */
  async admits(actor: DatingActor): Promise<boolean> {
    try {
      return (await this.experiments.expose('bee_pilot', flagContextOf(actor))) === BEE_ARM;
    } catch (error) {
      this.logger.warn(`could not resolve bee_pilot for ${actor.userId}: ${messageOf(error)}`);
      return false;
    }
  }

  /**
   * Which of these people Bee may propose, or show a proposal from — each
   * placed by their profile's country. Logs nothing.
   */
  async admittedAmong(
    people: readonly { readonly userId: string; readonly country: string | null }[],
  ): Promise<Set<string>> {
    const admitted = new Set<string>();
    await Promise.all(
      people.map(async (person) => {
        if (person.country === null) return;
        try {
          const arm = await this.experiments.assignmentFor('bee_pilot', {
            userId: person.userId,
            country: person.country,
          });
          if (arm === BEE_ARM) admitted.add(person.userId);
        } catch (error) {
          this.logger.warn(`could not resolve bee_pilot for ${person.userId}: ${messageOf(error)}`);
        }
      }),
    );
    return admitted;
  }
}
