/**
 * The two domain events dues react to (P103a; ADR-150 §3, §7).
 *
 * - **`dues.payment.updated`** (commerce) — an attempt settled, failed, or was
 *   disputed. The listener **re-reads the ledger** rather than trusting the
 *   payload and **rethrows**, because money has arrived and somebody is owed a
 *   period (the P61 rule). A charge is found by the attempt it cites. An
 *   announcement that beats the write citing it finds nothing and is dropped:
 *   the attempt's own caller acts on a synchronous outcome, and the settle job
 *   and the sweep re-read anything still in flight.
 * - **`group.updated`** with `change: 'membership'` (group) — somebody joined,
 *   left, was removed or banned. The payload names no person, so the group's
 *   active members are read once and every running cycle whose member is not
 *   among them **ends now**: no further charges, the open period voided, nothing
 *   refunded automatically (PRD §12 q1031). A member who is still there is left
 *   alone — lapsing never removes anybody (q1024), and leaving always stops dues.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import type { DomainEventEnvelope } from '@jeiger/contracts';

import { OnDomainEvent } from '../../../infra/event-bus/on-domain-event.decorator.js';
import { GROUP_EVENTS, type GroupEventsPort } from '../../group/group-events.port.js';
import { DuesCycleService } from './dues-cycle.service.js';
import { DuesStore } from './dues.store.js';

@Injectable()
export class DuesPaymentListener {
  private readonly logger = new Logger(DuesPaymentListener.name);

  constructor(
    private readonly store: DuesStore,
    private readonly cycle: DuesCycleService,
  ) {}

  @OnDomainEvent('dues.payment.updated')
  async onPayment(envelope: DomainEventEnvelope): Promise<void> {
    const payload = envelope.payload as { transactionId?: unknown } | null;
    const transactionId =
      envelope.subject.type === 'transaction' ? envelope.subject.id : payload?.transactionId;
    if (typeof transactionId !== 'string') {
      // A malformed envelope will not become well-formed by being redelivered.
      this.logger.error(`${envelope.name} ${envelope.id} names no transaction; ignored`);
      return;
    }

    const chargeId = (await this.store.findChargeByTransaction(transactionId))?.id ?? null;
    if (chargeId === null) {
      this.logger.warn(`${envelope.name}: no dues charge cites transaction ${transactionId}`);
      return;
    }
    // Rethrows: the bus redelivers, and the sweep is behind it.
    await this.cycle.settle(chargeId, transactionId);
  }
}

@Injectable()
export class DuesMembershipListener {
  private readonly logger = new Logger(DuesMembershipListener.name);

  constructor(
    private readonly store: DuesStore,
    private readonly cycle: DuesCycleService,
    @Inject(GROUP_EVENTS) private readonly groups: GroupEventsPort,
  ) {}

  @OnDomainEvent('group.updated')
  async onGroupUpdated(envelope: DomainEventEnvelope): Promise<void> {
    const payload = (envelope.payload ?? {}) as { groupId?: unknown; change?: unknown };
    if (payload.change !== 'membership') return;
    const groupId =
      typeof payload.groupId === 'string'
        ? payload.groupId
        : envelope.subject.type === 'group'
          ? envelope.subject.id
          : null;
    if (groupId === null) {
      this.logger.error(`${envelope.name} ${envelope.id} names no group; ignored`);
      return;
    }
    await this.reconcile(groupId);
  }

  /** End every running cycle in the group whose member has gone. Returns how many. */
  async reconcile(groupId: string, now: Date = new Date()): Promise<number> {
    const live = await this.store.liveDuesInGroup(groupId);
    if (live.length === 0) return 0;
    const members = new Set(await this.groups.activeMemberIds(groupId));
    let ended = 0;
    for (const peek of live) {
      if (peek.userId !== null && members.has(peek.userId)) continue;
      // oxlint-disable-next-line no-await-in-loop -- one member's row lock at a time.
      const done = await this.store.transaction(async (manager) => {
        const dues = await this.store.findDuesForUpdate(manager, peek.id);
        if (dues === null || dues.status === 'cancelled') return false;
        await this.cycle.end(manager, dues, 'system', null, 'left_group', now);
        return true;
      });
      if (done) ended += 1;
    }
    if (ended > 0) this.logger.log(`group ${groupId}: ended ${ended} dues cycle(s) for leavers`);
    return ended;
  }
}
