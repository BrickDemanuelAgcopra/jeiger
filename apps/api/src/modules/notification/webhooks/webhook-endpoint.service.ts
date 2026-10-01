/**
 * Webhook endpoints: register, edit, rotate, delete, and read what was sent
 * (P91c · `INT-1`; feature map §36 row 1 "webhooks (retries, logs)";
 * ADR-120). Three owners share one implementation — a **business** through
 * `/businesses/:businessId/developer/webhooks` (`permission.developer.manage`),
 * an **organization** through `/organizations/:organizationId/developer/webhooks`
 * (P101b's data feeds, ADR-142 §2: the same permission at the organization,
 * every topic about its active locations) and the **platform** through
 * `/admin/integrations/webhooks` (`permission.api.manage`, audited) — and an
 * operator may act on any owner's endpoint from the console.
 *
 * - **The secret is shown once**, on create and on rotate; only a sealed copy
 *   and its first characters are kept. Rotation replaces it at once — a
 *   receiver verifying against the old secret fails until it is updated
 *   (q771).
 * - **Registering is gated by `outbound_webhooks`**, asked here (the flag has
 *   no `gates`); listing, editing, disabling, deleting and resending are not,
 *   so turning the flag off stops new sends and strands nothing.
 * - **The URL is checked when saved** — scheme, port, and every address its
 *   host resolves to (`webhook-transport.ts`) — and again at every attempt,
 *   because DNS can change between the two.
 * - The cap (`webhooks.max_endpoints_per_owner`) is counted under the owner's
 *   advisory lock, so two concurrent registrations cannot both take the last
 *   place.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  WEBHOOK_TOPICS,
  isWebhookTopic,
  type WebhookAttempt,
  type WebhookDelivery,
  type WebhookDeliveryDetail,
  type WebhookDeliveryStatus,
  type WebhookEndpoint,
  type WebhookEndpointStatus,
  type WebhookEndpointWithSecret,
  type WebhookOwnerType,
  type WebhookTopic,
  WEBHOOK_SECRET_PREFIX,
} from '@jeiger/contracts';
import type { EntityManager } from 'typeorm';

import { mintPrefixedSecret } from '../../../common/bearer-token.js';
import { EnvService } from '../../../env/env.service.js';
import { QueueService } from '../../../infra/queue/queue.service.js';
import { AuditService } from '../../config/audit.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { FlagsService } from '../../flags/flags.service.js';
import {
  CREDENTIAL_VAULT,
  type CredentialVault,
} from '../../identity/crypto/credential-vault.port.js';
import {
  WEBHOOK_DELIVER_JOB,
  WEBHOOKS_QUEUE,
  webhookDeliverKey,
  type WebhookDeliverJob,
} from './webhook.constants.js';
import { WebhookRejectedError, invalidWebhook } from './webhook-errors.js';
import {
  WEBHOOK_TRANSPORT,
  WebhookTargetError,
  checkWebhookUrl,
  resolveWebhookTarget,
  type WebhookTransport,
} from './webhook-transport.js';
import {
  WebhookStore,
  type WebhookAttemptRow,
  type WebhookDeliveryRow,
  type WebhookEndpointRow,
  type WebhookOwnerKey,
} from './webhook.store.js';

/** Whose endpoints a call is about. `any` is the console acting on whichever owner. */
export type WebhookOwner =
  | { readonly type: 'platform' }
  | { readonly type: 'business'; readonly businessId: string }
  | { readonly type: 'organization'; readonly organizationId: string }
  | { readonly type: 'any' };

function ownerKeyOf(owner: Exclude<WebhookOwner, { type: 'any' }>): WebhookOwnerKey {
  switch (owner.type) {
    case 'platform':
      return { ownerType: 'platform' };
    case 'business':
      return { ownerType: 'business', businessId: owner.businessId };
    case 'organization':
      return { ownerType: 'organization', organizationId: owner.organizationId };
  }
}

/** Who is acting, and whether the act is an administrator's (and so audited). */
export interface WebhookActor {
  readonly userId: string;
  readonly admin: boolean;
}

export interface WebhookEndpointInput {
  readonly url: string;
  readonly description?: string | null | undefined;
  readonly topics: readonly string[];
}

export interface WebhookEndpointUpdate {
  readonly url?: string | undefined;
  readonly description?: string | null | undefined;
  readonly topics?: readonly string[] | undefined;
  readonly status?: WebhookEndpointStatus | undefined;
}

export interface WebhookDeliveryPage {
  readonly items: WebhookDelivery[];
  readonly nextCursor: string | null;
}

const SECRET_HINT_LENGTH = WEBHOOK_SECRET_PREFIX.length + 4;

export function toWebhookEndpoint(row: WebhookEndpointRow): WebhookEndpoint {
  return {
    id: row.id,
    ownerType: row.ownerType,
    businessId: row.businessId,
    organizationId: row.organizationId,
    url: row.url,
    description: row.description,
    topics: row.topics,
    status: row.status,
    secretHint: row.secretHint,
    lastDeliveredAt: row.lastDeliveredAt?.toISOString() ?? null,
    lastFailedAt: row.lastFailedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toWebhookDelivery(row: WebhookDeliveryRow): WebhookDelivery {
  return {
    id: row.id,
    endpointId: row.endpointId,
    eventId: row.eventId,
    topic: row.topic,
    status: row.status,
    attempts: row.attempts,
    nextAttemptAt: row.nextAttemptAt?.toISOString() ?? null,
    lastStatusCode: row.lastStatusCode,
    lastErrorCode: row.lastErrorCode,
    deliveredAt: row.deliveredAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

function toAttempt(row: WebhookAttemptRow): WebhookAttempt {
  return {
    attempt: row.attempt,
    attemptedAt: row.attemptedAt.toISOString(),
    statusCode: row.statusCode,
    errorCode: row.errorCode,
    durationMs: row.durationMs,
  };
}

/** What `admin_audit` keeps of an endpoint: never the secret, sealed or not. */
function auditable(row: WebhookEndpointRow): Record<string, unknown> {
  return {
    ownerType: row.ownerType,
    businessId: row.businessId,
    organizationId: row.organizationId,
    url: row.url,
    description: row.description,
    topics: row.topics,
    status: row.status,
    secretHint: row.secretHint,
  };
}

@Injectable()
export class WebhookEndpointService {
  private readonly logger = new Logger(WebhookEndpointService.name);

  constructor(
    private readonly store: WebhookStore,
    private readonly config: ConfigStore,
    private readonly flags: FlagsService,
    private readonly audit: AuditService,
    private readonly queues: QueueService,
    private readonly env: EnvService,
    @Inject(CREDENTIAL_VAULT) private readonly vault: CredentialVault,
    @Inject(WEBHOOK_TRANSPORT) private readonly transport: WebhookTransport,
  ) {}

  async list(owner: Exclude<WebhookOwner, { type: 'any' }>): Promise<WebhookEndpoint[]> {
    const rows = await this.store.endpointsOf(ownerKeyOf(owner));
    return rows.map(toWebhookEndpoint);
  }

  /** The console's list across owners. */
  async listAll(filter: {
    readonly ownerType?: WebhookOwnerType | undefined;
    readonly businessId?: string | undefined;
    readonly organizationId?: string | undefined;
  }): Promise<WebhookEndpoint[]> {
    return (await this.store.allEndpoints(filter)).map(toWebhookEndpoint);
  }

  async create(
    owner: Exclude<WebhookOwner, { type: 'any' }>,
    input: WebhookEndpointInput,
    actor: WebhookActor,
  ): Promise<WebhookEndpointWithSecret> {
    if (!(await this.flagOn(actor.userId))) {
      throw new WebhookRejectedError('flag', 'Outbound webhooks are switched off.');
    }
    const topics = this.checkTopics(input.topics);
    const url = await this.checkUrl(input.url);
    const description = this.checkDescription(input.description);
    const max = await this.config.get('webhooks.max_endpoints_per_owner');
    const minted = mintPrefixedSecret(WEBHOOK_SECRET_PREFIX);
    const ownerKey = ownerKeyOf(owner);

    const row = await this.store.transaction(async (manager) => {
      await this.store.lockOwner(ownerKey, manager);
      if ((await this.store.countOf(ownerKey, manager)) >= max) {
        throw new WebhookRejectedError(
          'limit_reached',
          `At most ${String(max)} webhook endpoints may be registered.`,
        );
      }
      const created = await this.store.insertEndpoint(
        {
          ownerType: owner.type,
          businessId: owner.type === 'business' ? owner.businessId : null,
          organizationId: owner.type === 'organization' ? owner.organizationId : null,
          url,
          description,
          topics,
          secretEncrypted: this.vault.seal('webhook_endpoints.secret', minted.token),
          secretHint: minted.token.slice(0, SECRET_HINT_LENGTH),
          actorId: actor.userId,
        },
        manager,
      );
      await this.audited(actor, 'webhook.create', created, null, auditable(created), manager);
      return created;
    });
    return { endpoint: toWebhookEndpoint(row), secret: minted.token };
  }

  async update(
    owner: WebhookOwner,
    id: string,
    update: WebhookEndpointUpdate,
    actor: WebhookActor,
  ): Promise<WebhookEndpoint> {
    const topics = update.topics === undefined ? undefined : this.checkTopics(update.topics);
    const url = update.url === undefined ? undefined : await this.checkUrl(update.url);
    const description =
      update.description === undefined ? undefined : this.checkDescription(update.description);

    const row = await this.store.transaction(async (manager) => {
      const before = await this.owned(owner, id, manager);
      const after = await this.store.updateEndpoint(
        id,
        { url, description, topics, status: update.status },
        actor.userId,
        manager,
      );
      await this.audited(
        actor,
        'webhook.update',
        after,
        auditable(before),
        auditable(after),
        manager,
      );
      return after;
    });
    return toWebhookEndpoint(row);
  }

  async rotate(
    owner: WebhookOwner,
    id: string,
    actor: WebhookActor,
  ): Promise<WebhookEndpointWithSecret> {
    const minted = mintPrefixedSecret(WEBHOOK_SECRET_PREFIX);
    const row = await this.store.transaction(async (manager) => {
      const before = await this.owned(owner, id, manager);
      const after = await this.store.rotateSecret(
        id,
        this.vault.seal('webhook_endpoints.secret', minted.token),
        minted.token.slice(0, SECRET_HINT_LENGTH),
        actor.userId,
        manager,
      );
      await this.audited(
        actor,
        'webhook.rotate_secret',
        after,
        { secretHint: before.secretHint },
        { secretHint: after.secretHint },
        manager,
      );
      return after;
    });
    return { endpoint: toWebhookEndpoint(row), secret: minted.token };
  }

  /** Delete an endpoint with its deliveries and their log. */
  async remove(owner: WebhookOwner, id: string, actor: WebhookActor): Promise<void> {
    await this.store.transaction(async (manager) => {
      const before = await this.owned(owner, id, manager);
      await this.store.deleteEndpoint(id, manager);
      await this.audited(actor, 'webhook.delete', before, auditable(before), null, manager);
    });
  }

  async deliveries(
    owner: WebhookOwner,
    id: string,
    query: {
      readonly status?: WebhookDeliveryStatus | undefined;
      readonly cursor?: string | undefined;
      readonly limit?: number | undefined;
    },
  ): Promise<WebhookDeliveryPage> {
    await this.owned(owner, id);
    const limit = query.limit ?? 50;
    const rows = await this.store.deliveriesOf(id, {
      status: query.status,
      before: cursorOf(query.cursor),
      limit: limit + 1,
    });
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return {
      items: page.map(toWebhookDelivery),
      nextCursor:
        rows.length > limit && last !== undefined
          ? `${String(last.createdAt.getTime())}.${last.id}`
          : null,
    };
  }

  async delivery(
    owner: WebhookOwner,
    endpointId: string,
    deliveryId: string,
  ): Promise<WebhookDeliveryDetail> {
    await this.owned(owner, endpointId);
    const row = await this.store.delivery(deliveryId);
    if (row?.endpointId !== endpointId) {
      throw new WebhookRejectedError('not_found', 'No such delivery.');
    }
    const attempts = await this.store.attemptsOf(deliveryId);
    return {
      delivery: toWebhookDelivery(row),
      payload: row.payload,
      attempts: attempts.map(toAttempt),
    };
  }

  /**
   * Send a finished delivery again, with a fresh schedule. Not gated by the
   * flag: it resends something that already happened, it begins nothing.
   */
  async redeliver(
    owner: WebhookOwner,
    endpointId: string,
    deliveryId: string,
    actor: WebhookActor,
    now = new Date(),
  ): Promise<WebhookDelivery> {
    const row = await this.store.transaction(async (manager) => {
      const endpoint = await this.owned(owner, endpointId, manager);
      const delivery = await this.store.delivery(deliveryId, manager, true);
      if (delivery?.endpointId !== endpointId) {
        throw new WebhookRejectedError('not_found', 'No such delivery.');
      }
      if (endpoint.status !== 'active') {
        throw new WebhookRejectedError('wrong_state', 'The endpoint is disabled.');
      }
      const requeued = await this.store.requeue(deliveryId, now, manager);
      if (requeued === null) {
        throw new WebhookRejectedError('wrong_state', 'The delivery is still being attempted.');
      }
      await this.audited(
        actor,
        'webhook.redeliver',
        endpoint,
        { deliveryId, status: delivery.status },
        { deliveryId, status: 'pending' },
        manager,
      );
      return requeued;
    });
    await this.enqueue(row.id, now);
    return toWebhookDelivery(row);
  }

  /* -------------------------------------------------------------- helpers */

  private async owned(
    owner: WebhookOwner,
    id: string,
    manager?: EntityManager,
  ): Promise<WebhookEndpointRow> {
    const row = await this.store.endpoint(id, manager, manager !== undefined);
    const mine =
      row !== null &&
      (owner.type === 'any' ||
        (owner.type === 'platform' && row.ownerType === 'platform') ||
        (owner.type === 'business' &&
          row.ownerType === 'business' &&
          row.businessId === owner.businessId) ||
        (owner.type === 'organization' &&
          row.ownerType === 'organization' &&
          row.organizationId === owner.organizationId));
    if (!mine) throw new WebhookRejectedError('not_found', 'No such webhook endpoint.');
    return row;
  }

  private checkTopics(raw: readonly string[]): WebhookTopic[] {
    const topics = [...new Set(raw)];
    if (topics.length === 0) {
      throw invalidWebhook('topics', 'too_small', 'Choose at least one topic.');
    }
    for (const [index, topic] of topics.entries()) {
      if (!isWebhookTopic(topic)) {
        throw invalidWebhook(
          `topics.${String(index)}`,
          'unknown_topic',
          `Not a webhook topic; one of ${WEBHOOK_TOPICS.join(', ')}.`,
        );
      }
    }
    return topics as WebhookTopic[];
  }

  private checkDescription(raw: string | null | undefined): string | null {
    const trimmed = raw?.trim() ?? '';
    if (trimmed.length > 200) {
      throw invalidWebhook('description', 'too_big', 'At most 200 characters.');
    }
    return trimmed.length === 0 ? null : trimmed;
  }

  private async checkUrl(raw: string): Promise<string> {
    const allowPrivate = this.allowPrivate();
    try {
      const url = checkWebhookUrl(raw.trim(), allowPrivate);
      await resolveWebhookTarget(this.transport, url, allowPrivate);
      if (url.href.length > 2_048) {
        throw invalidWebhook('url', 'too_big', 'At most 2,048 characters.');
      }
      return url.href;
    } catch (error) {
      if (error instanceof WebhookTargetError) {
        throw invalidWebhook('url', error.code, error.message);
      }
      throw error;
    }
  }

  private allowPrivate(): boolean {
    return !this.env.isProduction && this.env.optional('WEBHOOKS_ALLOW_PRIVATE_TARGETS') === true;
  }

  private async audited(
    actor: WebhookActor,
    action: string,
    row: WebhookEndpointRow,
    before: unknown,
    after: unknown,
    manager: EntityManager,
  ): Promise<void> {
    if (!actor.admin) return;
    await this.audit.record(
      {
        actorId: actor.userId,
        action,
        entityType: 'webhook_endpoint',
        entityId: row.id,
        before,
        after,
      },
      manager,
    );
  }

  private async enqueue(deliveryId: string, dueAt: Date): Promise<void> {
    try {
      await this.queues.add<WebhookDeliverJob>(
        WEBHOOKS_QUEUE,
        WEBHOOK_DELIVER_JOB,
        { deliveryId, dueAt: dueAt.toISOString() },
        { idempotencyKey: webhookDeliverKey(deliveryId, dueAt) },
      );
    } catch (error) {
      // The sweep re-enqueues a pending delivery whose job never arrived.
      this.logger.warn(
        `could not enqueue delivery ${deliveryId}; the sweep will: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }

  /** Every failure resolves the flag off — `FlagsService`'s own posture. */
  private async flagOn(userId: string): Promise<boolean> {
    try {
      return await this.flags.isOn('outbound_webhooks', { userId });
    } catch (error) {
      this.logger.warn(
        `could not resolve outbound_webhooks: ${error instanceof Error ? error.message : String(error)}`,
      );
      return false;
    }
  }
}

function cursorOf(cursor: string | undefined): { at: Date; id: string } | undefined {
  if (cursor === undefined) return undefined;
  const index = cursor.indexOf('.');
  if (index === -1) return undefined;
  return { at: new Date(Number(cursor.slice(0, index))), id: cursor.slice(index + 1) };
}
