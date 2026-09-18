/**
 * `user.mode_changed` → match timers pause and resume (P67 · `DATE-4`;
 * PRD `AUTH-5` "defined effect on matches and chats"; ADR-018's
 * `dating.mode_off_effects.pauseMatchTimers`).
 *
 * `modules/profile` announces the toggle rather than calling the modules
 * that react (P11), so this is where "match timers paused" is enacted. Both
 * directions are idempotent — a redelivered envelope pauses nothing twice
 * and resumes nothing twice — and a resume only takes effect for a match
 * whose other person has Date Mode on (`MatchService.resumeFor`).
 */

import { Injectable, Logger } from '@nestjs/common';
import type { DomainEventEnvelope } from '@jeiger/contracts';

import { OnDomainEvent } from '../../../infra/event-bus/on-domain-event.decorator.js';
import { MatchService } from './match.service.js';

@Injectable()
export class MatchModeListener {
  private readonly logger = new Logger(MatchModeListener.name);

  constructor(private readonly matches: MatchService) {}

  @OnDomainEvent('user.mode_changed')
  async onModeChanged(envelope: DomainEventEnvelope): Promise<void> {
    await this.handle(envelope);
  }

  async handle(
    envelope: DomainEventEnvelope,
  ): Promise<
    | { readonly paused: number }
    | { readonly resumed: number }
    | { readonly skipped: 'not_dating' | 'malformed' }
  > {
    const payload = (envelope.payload ?? {}) as {
      userId?: unknown;
      mode?: unknown;
      enabled?: unknown;
      changedAt?: unknown;
    };
    if (payload.mode !== 'dating') return { skipped: 'not_dating' };
    if (typeof payload.userId !== 'string' || typeof payload.enabled !== 'boolean') {
      return { skipped: 'malformed' };
    }
    const at =
      typeof payload.changedAt === 'string' && !Number.isNaN(Date.parse(payload.changedAt))
        ? new Date(payload.changedAt)
        : new Date(envelope.occurredAt);

    if (payload.enabled) {
      const resumed = await this.matches.resumeFor(payload.userId, at);
      if (resumed > 0) this.logger.log(`Date Mode on: resumed ${String(resumed)} match timer(s)`);
      return { resumed };
    }
    const paused = await this.matches.pauseFor(payload.userId, at);
    if (paused > 0) this.logger.log(`Date Mode off: paused ${String(paused)} match timer(s)`);
    return { paused };
  }
}
