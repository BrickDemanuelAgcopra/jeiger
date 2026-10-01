/**
 * Outbound webhook deliveries (P91c · `INT-1`; ADR-120 §3): fan a domain event
 * out to the endpoints that hear it, attempt each delivery, retry on the
 * schedule, sweep what a lost job left behind. `api-worker` only.
 *
 * - **One delivery per (endpoint, event)**, by a UNIQUE key, so a domain event
 *   redelivered by the bus creates nothing and enqueues nothing.
 * - **A deadline is a column** (`next_attempt_at`); the delayed job mirrors it
 *   and carries the instant it was scheduled for, and an attempt **claims** the
 *   row with one conditional update on that instant — so a stale job, a
 *   duplicate job and the sweep reduce to "exactly one matched". The claim
 *   pushes the column out by a lease, so nothing else starts an attempt while
 *   this one is on the wire, and a worker that dies mid-attempt is picked up
 *   by the sweep when the lease ends.
 * - **Nothing is held open across the network call**: claim, commit, send,
 *   then record the attempt and the next instant in a second transaction.
 * - **An attempt never throws for a receiver's failure.** A 5xx, a timeout or a
 *   refused address is an attempt row and a scheduled retry; BullMQ's own
 *   retries are for JEIGER's failures (the database, the vault).
 * - Any 2xx is success; a 3xx is a failure (redirects are not followed).
 */

import { randomUUID } from 'node:crypto';

import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  WEBHOOK_ID_HEADER,
  WEBHOOK_SIGNATURE_HEADER,
  WEBHOOK_TOPIC_HEADER,
  webhookEventOf,
  webhookRetryDelaySeconds,
  type DomainEventEnvelope,
  type WebhookPayload,
} from '@jeiger/contracts';
import { signWebhookPayload } from '@jeiger/contracts/webhook-crypto';

import { EnvService } from '../../../env/env.service.js';
import { QueueService } from '../../../infra/queue/queue.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { FlagsService } from '../../flags/flags.service.js';
import {
  CREDENTIAL_VAULT,
  type CredentialVault,
} from '../../identity/crypto/credential-vault.port.js';
import {
  WEBHOOK_DELIVER_JOB,
  WEBHOOK_SWEEP_BATCH,
  WEBHOOKS_QUEUE,
  webhookDeliverKey,
  webhookLeaseMs,
  type WebhookDeliverJob,
} from './webhook.constants.js';
import {
  WEBHOOK_TRANSPORT,
  checkWebhookUrl,
  networkErrorCode,
  resolveWebhookTarget,
  type WebhookTransport,
} from './webhook-transport.js';
import { WebhookStore, type WebhookAttemptOutcome } from './webhook.store.js';
import {
  ORGANIZATION_LOCATIONS,
  type OrganizationLocationsPort,
} from '../../business/organizations/organization-locations.port.js';

export type WebhookAttemptResult =
  | { readonly outcome: 'stale' }
  | { readonly outcome: 'abandoned'; readonly code: string }
  | {
      readonly outcome: 'delivered' | 'retrying' | 'failed';
      readonly statusCode: number | null;
      readonly errorCode: string | null;
    };

/** How long past its instant a pending delivery must be before the sweep re-enqueues it. */
const SWEEP_GRACE_MS = 60_000;

@Injectable()
export class WebhookDeliveryService {
  private readonly logger = new Logger(WebhookDeliveryService.name);

  constructor(
    private readonly store: WebhookStore,
    private readonly config: ConfigStore,
    private readonly flags: FlagsService,
    private readonly queues: QueueService,
    private readonly env: EnvService,
    @Inject(CREDENTIAL_VAULT) private readonly vault: CredentialVault,
    @Inject(WEBHOOK_TRANSPORT) private readonly transport: WebhookTransport,
    @Inject(ORGANIZATION_LOCATIONS) private readonly organizations: OrganizationLocationsPort,
  ) {}

  /**
   * Create a delivery for every active endpoint that hears this event, and
   * enqueue its first attempt. Answers how many were created. Throws on a
   * database failure, so the bus redelivers — the UNIQUE key makes that safe.
   *
   * P101b: an organization's feed hears the event when the listing is its
   * **active** location as the event is fanned out — so a location that left
   * is never fed, and one that joined is fed from then on, never backfilled.
   */
  async fanOut(envelope: DomainEventEnvelope, now = new Date()): Promise<number> {
    const event = webhookEventOf(envelope);
    if (event === null) return 0;
    if (!(await this.flagOn())) return 0;

    const organizationId = await this.organizations.activeOrganizationOf(event.businessId);
    const endpoints = await this.store.subscribers(event.topic, event.businessId, organizationId);
    let created = 0;
    for (const endpoint of endpoints) {
      const id = randomUUID();
      const payload: WebhookPayload = {
        id,
        eventId: event.eventId,
        topic: event.topic,
        occurredAt: event.occurredAt,
        businessId: event.businessId,
        data: { ...event.data },
      };
      // oxlint-disable-next-line no-await-in-loop -- a handful of endpoints, each its own row.
      const row = await this.store.insertDelivery({
        id,
        endpointId: endpoint.id,
        eventId: event.eventId,
        topic: event.topic,
        payload,
        nextAttemptAt: now,
      });
      if (row === null) continue;
      created += 1;
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await this.enqueue(row.id, now, 0);
    }
    return created;
  }

  /** One attempt at one delivery, if the row still says it is due at `dueAt`. */
  async attempt(deliveryId: string, dueAt: Date, now = new Date()): Promise<WebhookAttemptResult> {
    const timeoutMs = await this.config.get('webhooks.timeout_ms');
    const claimed = await this.store.transaction(async (manager) =>
      this.store.claim(
        deliveryId,
        dueAt,
        new Date(now.getTime() + webhookLeaseMs(timeoutMs)),
        manager,
      ),
    );
    if (claimed === null) return { outcome: 'stale' };

    const endpoint = await this.store.endpoint(claimed.endpointId);
    if (endpoint?.status !== 'active') {
      const code = endpoint === null ? 'endpoint_deleted' : 'endpoint_disabled';
      await this.store.transaction(async (manager) =>
        this.store.abandon(deliveryId, code, now, manager),
      );
      return { outcome: 'abandoned', code };
    }

    const body = JSON.stringify(claimed.payload);
    const secret = this.vault.open('webhook_endpoints.secret', endpoint.secretEncrypted);
    const allowPrivate =
      !this.env.isProduction && this.env.optional('WEBHOOKS_ALLOW_PRIVATE_TARGETS') === true;

    const startedAt = Date.now();
    let statusCode: number | null = null;
    let errorCode: string | null = null;
    try {
      const url = checkWebhookUrl(endpoint.url, allowPrivate);
      const target = await resolveWebhookTarget(this.transport, url, allowPrivate);
      statusCode = await this.transport.post(
        url,
        target,
        body,
        {
          [WEBHOOK_SIGNATURE_HEADER]: signWebhookPayload(secret, body, new Date()),
          [WEBHOOK_ID_HEADER]: claimed.id,
          [WEBHOOK_TOPIC_HEADER]: claimed.topic,
        },
        timeoutMs,
      );
    } catch (error) {
      errorCode = networkErrorCode(error);
    }
    const durationMs = Math.max(0, Date.now() - startedAt);
    const delivered = statusCode !== null && statusCode >= 200 && statusCode < 300;
    if (!delivered && errorCode === null) errorCode = `http_${String(statusCode ?? 0)}`;

    let next: WebhookAttemptOutcome['next'];
    if (delivered) {
      next = { status: 'delivered' };
    } else {
      const schedule = await this.config.get('webhooks.retry_schedule_seconds');
      const delay = webhookRetryDelaySeconds(claimed.cycleAttempts, schedule);
      next =
        delay === null
          ? { status: 'failed' }
          : { status: 'pending', at: new Date(now.getTime() + delay * 1_000) };
    }

    await this.store.recordAttempt(claimed, {
      attemptedAt: now,
      statusCode,
      errorCode: delivered ? null : errorCode,
      durationMs,
      next,
    });
    try {
      await this.store.markEndpointOutcome(endpoint.id, delivered, now);
    } catch (error) {
      this.logger.warn(
        `could not stamp endpoint ${endpoint.id}: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
    }
    if (next.status === 'pending') {
      await this.enqueue(claimed.id, next.at, next.at.getTime() - now.getTime());
    }
    return {
      outcome: delivered ? 'delivered' : next.status === 'pending' ? 'retrying' : 'failed',
      statusCode,
      errorCode: delivered ? null : errorCode,
    };
  }

  /**
   * Bookkeeping: re-enqueue every pending delivery whose instant passed more
   * than a minute ago (its job was lost, or its worker died holding the
   * lease), and prune finished deliveries past the retention.
   */
  async sweep(now = new Date()): Promise<{ readonly requeued: number; readonly pruned: number }> {
    const overdue = await this.store.overdue(
      new Date(now.getTime() - SWEEP_GRACE_MS),
      WEBHOOK_SWEEP_BATCH,
    );
    for (const row of overdue) {
      // oxlint-disable-next-line no-await-in-loop -- one add per row; the batch is bounded.
      await this.enqueue(row.id, row.nextAttemptAt, 0);
    }
    const retentionDays = await this.config.get('webhooks.delivery_retention_days');
    const pruned = await this.store.prune(
      new Date(now.getTime() - retentionDays * 86_400_000),
      WEBHOOK_SWEEP_BATCH,
    );
    return { requeued: overdue.length, pruned };
  }

  private async enqueue(deliveryId: string, dueAt: Date, delayMs: number): Promise<void> {
    try {
      await this.queues.add<WebhookDeliverJob>(
        WEBHOOKS_QUEUE,
        WEBHOOK_DELIVER_JOB,
        { deliveryId, dueAt: dueAt.toISOString() },
        {
          idempotencyKey: webhookDeliverKey(deliveryId, dueAt),
          ...(delayMs > 0 ? { delay: delayMs } : {}),
        },
      );
    } catch (error) {
      this.logger.warn(
        `could not enqueue delivery ${deliveryId}; the sweep will: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }

  /**
   * Asked with no context: the fan-out has no person. A flag targeted at a
   * country or a plan therefore resolves off here ("a dimension the context
   * cannot answer does not match") — the flag is a platform switch (q769).
   */
  private async flagOn(): Promise<boolean> {
    try {
      return await this.flags.isOn('outbound_webhooks');
    } catch (error) {
      this.logger.warn(
        `could not resolve outbound_webhooks: ${error instanceof Error ? error.message : String(error)}`,
      );
      return false;
    }
  }
}
