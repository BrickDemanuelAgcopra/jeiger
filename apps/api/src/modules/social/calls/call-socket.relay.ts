/**
 * `call.updated` → both people's sockets (`SOC-3`; TASK-104a).
 *
 * Every move a call makes is published after commit, wherever it was made —
 * a party's `POST` in `api-core`, or the ring timeout and duration cap in
 * `api-worker`, which has no socket server of its own. This listener is the
 * one path from a move to a socket, registered only where `/ws/chat` runs
 * (`SocialModule.forRoot({ gateways: true })`), so the two cannot disagree.
 * Its consumer group is per class, so a fleet of `api-core` replicas handles
 * each event once and the Redis adapter carries the emit to every replica.
 *
 * **It sends the call as it now stands**, re-read from the table rather than
 * taken from the payload: a redelivered event says what is true, not what
 * was. A ring whose time has passed is never announced — a redelivery an hour
 * late must not make a phone ring.
 *
 * Nothing is rethrown. A socket nobody holds open misses nothing that matters:
 * a client reads the call by `GET` when it reconnects.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type { DomainEventEnvelope } from '@jeiger/contracts';

import { OnDomainEvent } from '../../../infra/event-bus/on-domain-event.decorator.js';
import { ChatGateway } from '../gateways/chat.gateway.js';
import { CallStore } from './call.store.js';
import { CALL_CLOCK, toCall, type CallClock } from './call.service.js';

@Injectable()
export class CallSocketRelay {
  private readonly logger = new Logger(CallSocketRelay.name);
  private readonly clock: CallClock;

  constructor(
    private readonly store: CallStore,
    private readonly gateway: ChatGateway,
    @Optional() @Inject(CALL_CLOCK) clock?: CallClock,
  ) {
    this.clock = clock ?? (() => new Date());
  }

  @OnDomainEvent('call.updated')
  async handle(envelope: DomainEventEnvelope): Promise<void> {
    const callId = (envelope.payload as { callId?: unknown } | null)?.callId;
    if (typeof callId !== 'string') {
      this.logger.error('call.updated named no call; not relayed');
      return;
    }
    try {
      const row = await this.store.find(callId);
      if (row === null) return;
      if (row.status === 'ringing' && row.ringExpiresAt <= this.clock()) return;
      await this.gateway.emitCall(toCall(row));
    } catch (error) {
      this.logger.warn(
        `could not relay call ${callId}: ` +
          (error instanceof Error ? error.message : String(error)),
      );
    }
  }
}
