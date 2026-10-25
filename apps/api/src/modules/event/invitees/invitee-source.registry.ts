/**
 * `InviteeSourceRegistry` — who the invitee picker may suggest (TASK-170 ·
 * `EVT-11`; PRD §12 q1266, PDD §8.13).
 *
 * "Accepted friends, past guests of your events and members of your groups"
 * are four modules' rows (social, event, rsvp, group), and CLAUDE.md forbids
 * this module from reading any but its own. So each owner registers a
 * **source** in its own `onModuleInit` that answers account ids only, already
 * filtered by its own rule (a friendship that is accepted, a membership that is
 * active in an approved group); the picker merges them, names them through
 * `PROFILE_NAMES` and decides nothing else about who they are.
 *
 * - A duplicate name **warns and replaces** — a dynamic module can be built
 *   twice in one root (q717), and a throw there would take the process down.
 * - A source that throws is **left out** and logged: a suggestion is a
 *   convenience, and the typed entry beside the picker always works, so one
 *   owner's outage costs its suggestions, never the form.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { FlagContext, InviteeSource } from '@jeiger/contracts';

/** What every source is told about the question. */
export interface InviteeSourceQuery {
  /** The organizer asking. */
  readonly userId: string;
  /** The event being filled in, so a source may leave it out of "past". */
  readonly eventId: string;
  /**
   * The organizer's other events, newest first, bounded — the event module's
   * answer, so a source that keys on events (RSVPs) never asks who organised what.
   */
  readonly organizedEventIds: readonly string[];
  /** For a source whose own feature is behind a flag (friends). */
  readonly flags: FlagContext;
  /** The most ids this source should answer; it may answer fewer. */
  readonly limit: number;
}

export interface InviteeSourceContributor {
  /** Unique per contributor — the log name and the duplicate check (`rsvp.going`). */
  readonly name: string;
  /** Which kind of suggestion its ids are; several contributors may share one. */
  readonly source: InviteeSource;
  /** Account ids, most relevant first. Never the caller's own. */
  suggest(query: InviteeSourceQuery): Promise<readonly string[]>;
}

@Injectable()
export class InviteeSourceRegistry {
  private readonly logger = new Logger(InviteeSourceRegistry.name);
  private readonly sources: InviteeSourceContributor[] = [];

  register(source: InviteeSourceContributor): void {
    const existing = this.sources.findIndex((candidate) => candidate.name === source.name);
    if (existing !== -1) {
      this.logger.warn(`invitee source "${source.name}" registered twice; keeping the later one`);
      this.sources.splice(existing, 1);
    }
    this.sources.push(source);
  }

  /** Each source's ids, in registration order; a source that threw is absent. */
  async collect(
    query: InviteeSourceQuery,
  ): Promise<{ readonly source: InviteeSource; readonly ids: readonly string[] }[]> {
    const answers = await Promise.all(
      this.sources.map(async (source) => {
        try {
          return { source: source.source, ids: await source.suggest(query) };
        } catch (error) {
          this.logger.error(
            `invitee source "${source.name}" could not answer for ${query.userId}: ` +
              (error instanceof Error ? error.message : String(error)),
          );
          return undefined;
        }
      }),
    );
    return answers.filter((answer) => answer !== undefined);
  }
}
