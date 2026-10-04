/**
 * Conversions, from the domain events an experiment may count (TASK-105a ·
 * `FLAG-1`). One handler per `EXPERIMENT_GOALS` entry, each knowing whose
 * conversion its event is:
 *
 * - `match.created` — both people of the match (`payload.userIds`); the
 *   actor is `system`, because a match is made by the second like.
 * - `event.sent` — the user who sent the Date Event (the user actor); a
 *   `system` actor converts nobody.
 *
 * A conversion counts once per person per experiment and only when the event
 * happened at or after the person's first exposure (the store's guards), so a
 * redelivered event changes nothing — Redis Streams deliver at least once.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { DomainEventEnvelope, ExperimentGoal } from '@jeiger/contracts';
import { z } from 'zod';

import { OnDomainEvent } from '../../../infra/event-bus/on-domain-event.decorator.js';
import { ExperimentsService } from './experiments.service.js';

const MatchPayloadSchema = z.object({ userIds: z.array(z.uuid()).min(1).max(2) });

@Injectable()
export class ExperimentConversionsConsumer {
  private readonly logger = new Logger(ExperimentConversionsConsumer.name);

  constructor(private readonly experiments: ExperimentsService) {}

  @OnDomainEvent('match.created')
  async onMatch(envelope: DomainEventEnvelope): Promise<void> {
    const parsed = MatchPayloadSchema.safeParse(envelope.payload);
    if (!parsed.success) {
      this.logger.warn(`match.created ${envelope.id} names nobody; no conversion recorded`);
      return;
    }
    await this.record('match.created', parsed.data.userIds, envelope);
  }

  @OnDomainEvent('event.sent')
  async onEventSent(envelope: DomainEventEnvelope): Promise<void> {
    if (envelope.actor.type !== 'user' || envelope.actor.id === undefined) return;
    await this.record('event.sent', [envelope.actor.id], envelope);
  }

  private async record(
    goal: ExperimentGoal,
    userIds: readonly string[],
    envelope: DomainEventEnvelope,
  ): Promise<void> {
    // A rejection leaves the message unacknowledged, so it is redelivered.
    await this.experiments.recordConversions(goal, userIds, new Date(envelope.occurredAt));
  }
}
