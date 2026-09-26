/**
 * The provider registry's console half (P91c · `INT-1`; feature map §36 row 1
 * "keys, rate limits, provider priority … error logs"; ADR-120). The console
 * itself is TASK-091d.
 *
 * What a row may say is narrower than the table allows, and the rules are
 * here rather than in a CHECK because each needs the catalogue:
 *
 * - a **priority** only on a kind that reads a failover order — elsewhere it
 *   would be a number that silently does nothing (`failover_unsupported`);
 * - **settings** only on AI, and a model only for a capability the vendor
 *   offers and that may fail over at all (never `embed`);
 * - a **credential** only where the catalogue says the secret is sealed on the
 *   row (`vault`) — a provider whose secret is an environment value refuses
 *   one (`secret_is_environment`), so the console can never create a second,
 *   silently ignored copy of a deployment secret.
 *
 * Every write takes the row lock, writes `admin_audit` in its transaction —
 * the credential's *presence*, never its value — and clears this process's
 * cached rows.
 */

import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource } from 'typeorm';
import {
  AI_FAILOVER_CAPABILITIES,
  INTEGRATION_PROVIDERS,
  IntegrationProviderSettingsSchema,
  PROVIDER_CAPABILITIES,
  integrationProviderDefinition,
  isFailoverKind,
  type AiCapability,
  type AiProviderName,
  type IntegrationError,
  type IntegrationKind,
  type IntegrationProvider,
  type IntegrationProviderDefinition,
  type IntegrationProviderKey,
  type IntegrationProviderSettings,
} from '@jeiger/contracts';
import type { ApiEnv } from '@jeiger/config';

import { EnvService } from '../../../env/env.service.js';
import {
  CREDENTIAL_VAULT,
  type CredentialVault,
} from '../../identity/crypto/credential-vault.port.js';
import { isPlaceholderKey } from '../../ai/providers/ai-provider.port.js';
import { AuditService } from '../audit.service.js';
import { IntegrationRegistry } from './integration-registry.service.js';
import { IntegrationStore, type IntegrationProviderRow } from './integration.store.js';

export type IntegrationRejection = 'not_found' | 'invalid';

export interface IntegrationFieldError {
  readonly field: string;
  readonly code: string;
  readonly message: string;
}

export class IntegrationRejectedError extends Error {
  constructor(
    readonly reason: IntegrationRejection,
    message: string,
    readonly fieldErrors: readonly IntegrationFieldError[] = [],
  ) {
    super(message);
    this.name = 'IntegrationRejectedError';
  }
}

function invalid(field: string, code: string, message: string): IntegrationRejectedError {
  return new IntegrationRejectedError('invalid', 'The provider could not be saved as written.', [
    { field, code, message },
  ]);
}

export interface IntegrationProviderUpdate {
  readonly enabled?: boolean | undefined;
  readonly priority?: number | null | undefined;
  readonly rateLimitPerMinute?: number | null | undefined;
  readonly settings?: Record<string, unknown> | undefined;
}

export interface IntegrationErrorPage {
  readonly items: IntegrationError[];
  readonly nextCursor: string | null;
}

@Injectable()
export class IntegrationAdminService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: IntegrationStore,
    private readonly registry: IntegrationRegistry,
    private readonly audit: AuditService,
    private readonly env: EnvService,
    @Inject(CREDENTIAL_VAULT) private readonly vault: CredentialVault,
  ) {}

  /** Every catalogued provider, in catalogue order, with its row (or the seeded state). */
  async list(): Promise<IntegrationProvider[]> {
    const rows = new Map((await this.store.rows()).map((row) => [row.providerKey, row] as const));
    return INTEGRATION_PROVIDERS.map((definition) =>
      this.view(definition, rows.get(definition.key) ?? null),
    );
  }

  async update(
    key: IntegrationProviderKey,
    update: IntegrationProviderUpdate,
    actorId: string,
  ): Promise<IntegrationProvider> {
    const definition = this.definitionOf(key);
    const settings =
      update.settings === undefined ? undefined : this.checkSettings(definition, update.settings);
    if (
      update.priority !== undefined &&
      update.priority !== null &&
      !isFailoverKind(definition.kind)
    ) {
      throw invalid(
        'priority',
        'failover_unsupported',
        `${definition.label} is never failed over to, so a priority would do nothing.`,
      );
    }

    const row = await this.dataSource.transaction(async (manager) => {
      const before = await this.store.rowFor(key, manager, true);
      const after = await this.store.upsert(
        key,
        {
          enabled: update.enabled ?? before?.enabled ?? true,
          priority: update.priority === undefined ? (before?.priority ?? null) : update.priority,
          rateLimitPerMinute:
            update.rateLimitPerMinute === undefined
              ? (before?.rateLimitPerMinute ?? null)
              : update.rateLimitPerMinute,
          settings: settings ?? before?.settings ?? {},
        },
        actorId,
        manager,
      );
      await this.audit.record(
        {
          actorId,
          action: 'integration.update',
          entityType: 'integration_provider',
          entityId: key,
          before: before === null ? null : auditable(before),
          after: auditable(after),
        },
        manager,
      );
      return after;
    });
    this.registry.invalidate();
    return this.view(definition, row);
  }

  /** Seal and store a `vault` provider's credential. */
  async setCredential(
    key: IntegrationProviderKey,
    credential: string,
    actorId: string,
  ): Promise<IntegrationProvider> {
    const definition = this.definitionOf(key);
    if (definition.secretSource !== 'vault') {
      throw invalid(
        'credential',
        definition.secretSource === 'environment' ? 'secret_is_environment' : 'no_secret',
        definition.secretSource === 'environment'
          ? `${definition.label}'s secret is the deployment value ${definition.secretEnv.join(', ')}.`
          : `${definition.label} needs no secret.`,
      );
    }
    const sealed = this.vault.seal('integration_providers.credential', credential);
    await this.writeCredential(definition, sealed, actorId, 'integration.credential_set');
    return this.viewOf(definition);
  }

  async clearCredential(
    key: IntegrationProviderKey,
    actorId: string,
  ): Promise<IntegrationProvider> {
    const definition = this.definitionOf(key);
    await this.writeCredential(definition, null, actorId, 'integration.credential_clear');
    return this.viewOf(definition);
  }

  async errors(query: {
    readonly provider?: string | undefined;
    readonly kind?: string | undefined;
    readonly cursor?: string | undefined;
    readonly limit?: number | undefined;
  }): Promise<IntegrationErrorPage> {
    const limit = query.limit ?? 50;
    const keys =
      query.provider !== undefined
        ? [query.provider]
        : query.kind !== undefined
          ? INTEGRATION_PROVIDERS.filter((entry) => entry.kind === query.kind).map(
              (entry) => entry.key,
            )
          : undefined;
    const before = cursorOf(query.cursor);
    const rows = await this.store.errors({ providerKeys: keys, before, limit: limit + 1 });
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return {
      items: page.map((row) => ({
        id: row.id,
        provider: row.providerKey,
        kind: (integrationProviderDefinition(row.providerKey)?.kind ?? 'email') as IntegrationKind,
        operation: row.operation,
        code: row.code,
        occurredAt: row.occurredAt.toISOString(),
      })),
      nextCursor:
        rows.length > limit && last !== undefined
          ? `${String(last.occurredAt.getTime())}.${last.id}`
          : null,
    };
  }

  /* -------------------------------------------------------------- helpers */

  private definitionOf(key: string): IntegrationProviderDefinition {
    const definition = integrationProviderDefinition(key);
    if (definition === undefined) {
      throw new IntegrationRejectedError('not_found', `No provider "${key}" is catalogued.`);
    }
    return definition;
  }

  private checkSettings(
    definition: IntegrationProviderDefinition,
    raw: Record<string, unknown>,
  ): IntegrationProviderSettings {
    const parsed = IntegrationProviderSettingsSchema.safeParse(raw);
    if (!parsed.success) {
      throw new IntegrationRejectedError(
        'invalid',
        'The provider could not be saved as written.',
        parsed.error.issues.map((issue) => ({
          field: ['settings', ...issue.path.map(String)].join('.'),
          code: issue.code,
          message: issue.message,
        })),
      );
    }
    const models = parsed.data.models ?? {};
    if (Object.keys(models).length > 0 && definition.kind !== 'ai') {
      throw invalid('settings.models', 'not_ai', 'Only an AI provider takes models.');
    }
    for (const capability of Object.keys(models) as AiCapability[]) {
      const field = `settings.models.${capability}`;
      if (!(AI_FAILOVER_CAPABILITIES as readonly string[]).includes(capability)) {
        throw invalid(
          field,
          'failover_unsupported',
          'An embedding is never failed over: vectors from another model are not comparable.',
        );
      }
      if (!PROVIDER_CAPABILITIES[definition.name as AiProviderName].includes(capability)) {
        throw invalid(field, 'unsupported', `${definition.label} does not offer "${capability}".`);
      }
    }
    return parsed.data;
  }

  private async writeCredential(
    definition: IntegrationProviderDefinition,
    sealed: Buffer | null,
    actorId: string,
    action: string,
  ): Promise<void> {
    const key = definition.key as IntegrationProviderKey;
    await this.dataSource.transaction(async (manager) => {
      const before = await this.store.rowFor(key, manager, true);
      await this.store.setCredential(key, sealed, actorId, manager);
      await this.audit.record(
        {
          actorId,
          action,
          entityType: 'integration_provider',
          entityId: key,
          before: { hasCredential: before?.credentialEncrypted != null },
          after: { hasCredential: sealed !== null },
        },
        manager,
      );
    });
    this.registry.invalidate();
  }

  private async viewOf(definition: IntegrationProviderDefinition): Promise<IntegrationProvider> {
    const row = await this.store.rowFor(
      definition.key as IntegrationProviderKey,
      this.dataSource.manager,
    );
    return this.view(definition, row);
  }

  private view(
    definition: IntegrationProviderDefinition,
    row: IntegrationProviderRow | null,
  ): IntegrationProvider {
    const hasCredential = definition.secretSource === 'vault' && row?.credentialEncrypted != null;
    return {
      key: definition.key as IntegrationProviderKey,
      kind: definition.kind,
      name: definition.name,
      label: definition.label,
      secretSource: definition.secretSource,
      secretEnv: [...definition.secretEnv],
      failover: isFailoverKind(definition.kind),
      enabled: row?.enabled ?? true,
      priority: row?.priority ?? null,
      rateLimitPerMinute: row?.rateLimitPerMinute ?? null,
      settings: row?.settings ?? {},
      configured:
        definition.secretSource === 'none'
          ? true
          : definition.secretSource === 'vault'
            ? hasCredential
            : definition.secretEnv.every((name) => this.deployed(name)),
      hasCredential,
      updatedAt: row === null ? null : row.updatedAt.toISOString(),
    };
  }

  /** Is an environment value deployed and not a placeholder? Reads presence, never the value out. */
  private deployed(name: string): boolean {
    const value = this.env.optional(name as keyof ApiEnv);
    if (value === undefined || value === null) return false;
    return typeof value !== 'string' || !isPlaceholderKey(value);
  }
}

/** What `admin_audit` keeps of a row: everything but the sealed credential. */
function auditable(row: IntegrationProviderRow): Record<string, unknown> {
  return {
    enabled: row.enabled,
    priority: row.priority,
    rateLimitPerMinute: row.rateLimitPerMinute,
    settings: row.settings,
    hasCredential: row.credentialEncrypted !== null,
  };
}

function cursorOf(cursor: string | undefined): { at: Date; id: string } | undefined {
  if (cursor === undefined) return undefined;
  const [ms, id] = cursor.split('.');
  if (ms === undefined || id === undefined) return undefined;
  return { at: new Date(Number(ms)), id };
}
