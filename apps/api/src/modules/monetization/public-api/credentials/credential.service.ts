/**
 * API keys and OAuth clients (feature map §36 row 2: "keys, OAuth
 * clients/secrets, scopes … revoke").
 *
 * **Shown once, stored as a hash.** A key and a client secret are ADR-054
 * bearer credentials with a visible prefix (`mintPrefixedSecret`): the answer to
 * the create is the only time the secret exists outside the caller's hands, and
 * a database read yields nothing that works. A key keeps its first eleven
 * characters (`jk_` + eight) so a person can tell two apart on a screen.
 *
 * **Scopes are bounded by the tier.** A credential may only carry scopes the
 * application's tier sells; the gateway narrows again on every call, so moving
 * the application to a smaller tier takes effect at once without rewriting a
 * credential. P100h: and by the **owner** — a network's credential never
 * carries `leads:read` (`apiScopesForOwner`, PRD §12 q922), refused here as
 * `not_for_owner` before the tier is asked.
 *
 * A write asks `api.access` first, then counts live credentials under the
 * application's row lock against `public_api.credentials_max_per_application`.
 * Revoking is never gated: a switch turned off must never strand a leaked key.
 */

import { randomBytes } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import {
  ApiKeyInputSchema,
  ApiOauthClientInputSchema,
  API_CLIENT_ID_PREFIX,
  API_CLIENT_SECRET_PREFIX,
  API_KEY_PREFIX,
  apiScopesForOwner,
  planSellsScope,
  type ApiKey,
  type ApiKeyCreated,
  type ApiKeyInput,
  type ApiOauthClient,
  type ApiOauthClientCreated,
  type ApiOauthClientInput,
  type PublicApiScope,
} from '@jeiger/contracts';

import { mintPrefixedSecret } from '../../../../common/bearer-token.js';
import { AuditService } from '../../../config/audit.service.js';
import { ConfigStore } from '../../../config/config-store.service.js';
import { ApplicationService } from '../applications/application.service.js';
import { AUDIT_ACTION, AUDIT_ENTITY } from '../public-api.constants.js';
import { PublicApiRejectedError } from '../public-api.errors.js';
import { PublicApiStore } from '../public-api.store.js';
import type { ApiApplicationRow, ApiOwner } from '../public-api.types.js';
import { toApiKey, toApiOauthClient } from '../public-api.views.js';

const KEY_DISPLAY_PREFIX_LENGTH = API_KEY_PREFIX.length + 8;

type CredentialKind = 'key' | 'client';

@Injectable()
export class CredentialService {
  constructor(
    private readonly store: PublicApiStore,
    private readonly applications: ApplicationService,
    private readonly config: ConfigStore,
    private readonly audit: AuditService,
  ) {}

  async keys(owner: ApiOwner, applicationId: string): Promise<ApiKey[]> {
    await this.applications.owned(owner, applicationId);
    return (await this.store.keysOf(applicationId)).map(toApiKey);
  }

  async clients(owner: ApiOwner, applicationId: string): Promise<ApiOauthClient[]> {
    await this.applications.owned(owner, applicationId);
    return (await this.store.clientsOf(applicationId)).map(toApiOauthClient);
  }

  async createKey(
    owner: ApiOwner,
    applicationId: string,
    input: ApiKeyInput,
    actorId: string,
  ): Promise<ApiKeyCreated> {
    parsedOrRefused(ApiKeyInputSchema.safeParse(input));
    const application = await this.writable(owner, applicationId, input.scopes);
    const minted = mintPrefixedSecret(API_KEY_PREFIX);
    const row = await this.withinCap(application, async (manager) =>
      this.store.insertKey(
        {
          applicationId,
          name: input.name,
          keyHash: minted.hash,
          prefix: minted.token.slice(0, KEY_DISPLAY_PREFIX_LENGTH),
          scopes: dedupe(input.scopes),
          allowedCidrs: dedupe(input.allowedCidrs),
          createdBy: actorId,
        },
        manager,
      ),
    );
    return { key: toApiKey(row), secret: minted.token };
  }

  async createClient(
    owner: ApiOwner,
    applicationId: string,
    input: ApiOauthClientInput,
    actorId: string,
  ): Promise<ApiOauthClientCreated> {
    parsedOrRefused(ApiOauthClientInputSchema.safeParse(input));
    const application = await this.writable(owner, applicationId, input.scopes);
    const secret = mintPrefixedSecret(API_CLIENT_SECRET_PREFIX);
    const clientId = `${API_CLIENT_ID_PREFIX}${randomBytes(16).toString('base64url')}`;
    const row = await this.withinCap(application, async (manager) =>
      this.store.insertClient(
        {
          applicationId,
          name: input.name,
          clientId,
          secretHash: secret.hash,
          scopes: dedupe(input.scopes),
          createdBy: actorId,
        },
        manager,
      ),
    );
    return { client: toApiOauthClient(row), clientSecret: secret.token };
  }

  /** The owner's revoke. Never gated; a second revoke is a 409, not a silent success. */
  async revoke(
    kind: CredentialKind,
    owner: ApiOwner,
    applicationId: string,
    credentialId: string,
    actorId: string,
    now = new Date(),
  ): Promise<void> {
    await this.applications.owned(owner, applicationId);
    await this.revokeWithin(kind, applicationId, credentialId, actorId, now, false);
  }

  /** An administrator's revoke — the abuse control (feature map §39), audited. */
  async adminRevoke(
    kind: CredentialKind,
    credentialId: string,
    actorId: string,
    now = new Date(),
  ): Promise<void> {
    const found =
      kind === 'key'
        ? await this.store.findKey(credentialId)
        : await this.store.findClient(credentialId);
    if (found === null) {
      throw new PublicApiRejectedError('not_found', 'There is no such credential.');
    }
    await this.revokeWithin(kind, found.applicationId, credentialId, actorId, now, true);
  }

  private async revokeWithin(
    kind: CredentialKind,
    applicationId: string,
    credentialId: string,
    actorId: string,
    now: Date,
    audited: boolean,
  ): Promise<void> {
    const table = kind === 'key' ? 'api_keys' : 'api_oauth_clients';
    await this.store.transaction(async (manager) => {
      const credential =
        kind === 'key'
          ? await this.store.findKey(credentialId, manager)
          : await this.store.findClient(credentialId, manager);
      if (credential?.applicationId !== applicationId) {
        throw new PublicApiRejectedError('not_found', 'There is no such credential.');
      }
      if (!(await this.store.revoke(table, credentialId, actorId, now, manager))) {
        throw new PublicApiRejectedError('wrong_state', 'That credential is already revoked.');
      }
      if (audited) {
        await this.audit.record(
          {
            actorId,
            action: kind === 'key' ? AUDIT_ACTION.keyRevoke : AUDIT_ACTION.clientRevoke,
            entityType: kind === 'key' ? AUDIT_ENTITY.key : AUDIT_ENTITY.client,
            entityId: credentialId,
            before: { status: 'active', applicationId },
            after: { status: 'revoked' },
          },
          manager,
        );
      }
    });
  }

  /** Access, ownership, an active application, scopes the owner may hold and the tier sells — before any lock. */
  private async writable(
    owner: ApiOwner,
    applicationId: string,
    scopes: readonly PublicApiScope[],
  ): Promise<ApiApplicationRow> {
    const application = await this.applications.owned(owner, applicationId);
    await this.applications.assertAccess(owner);
    if (application.status !== 'active') {
      throw new PublicApiRejectedError(
        'wrong_state',
        'A suspended application cannot be given new credentials.',
      );
    }
    const holdable = apiScopesForOwner(owner.type);
    const foreign = scopes
      .map((scope, index) => ({ scope, index }))
      .filter(({ scope }) => !holdable.includes(scope));
    if (foreign.length > 0) {
      throw new PublicApiRejectedError(
        'invalid',
        `A ${owner.type}’s credential cannot carry every scope asked for.`,
        {
          fieldErrors: foreign.map(({ scope, index }) => ({
            field: `scopes.${String(index)}`,
            code: 'not_for_owner',
            message: `A ${owner.type} cannot hold ${scope}.`,
          })),
        },
      );
    }
    const plan = await this.store.findPlan(application.apiPlanId);
    const unsold = scopes
      .map((scope, index) => ({ scope, index }))
      .filter(({ scope }) => plan === null || !planSellsScope(plan, scope));
    if (unsold.length > 0) {
      throw new PublicApiRejectedError(
        'invalid',
        'The application’s plan does not include every scope asked for.',
        {
          fieldErrors: unsold.map(({ scope, index }) => ({
            field: `scopes.${String(index)}`,
            code: 'not_in_plan',
            message: `The plan does not include ${scope}.`,
          })),
        },
      );
    }
    return application;
  }

  private async withinCap<T>(
    application: ApiApplicationRow,
    insert: (manager: EntityManager) => Promise<T>,
  ): Promise<T> {
    const max = await this.config.get('public_api.credentials_max_per_application');
    return this.store.transaction(async (manager) => {
      const locked = await this.store.lockApplication(application.id, manager);
      if (locked?.status !== 'active') {
        throw new PublicApiRejectedError(
          'wrong_state',
          'A suspended application cannot be given new credentials.',
        );
      }
      if ((await this.store.countLiveCredentials(application.id, manager)) >= max) {
        throw new PublicApiRejectedError(
          'limit_reached',
          `An application may hold ${String(max)} live credentials. Revoke one first.`,
          { max },
        );
      }
      return insert(manager);
    });
  }
}

function dedupe<T>(values: readonly T[]): T[] {
  return [...new Set(values)];
}

/** The contracts schema's verdict — the strict CIDR check the DTO's pattern only approximates. */
function parsedOrRefused(
  result:
    | { success: true }
    | {
        success: false;
        error: { issues: readonly { path: PropertyKey[]; code: string; message: string }[] };
      },
): void {
  if (result.success) return;
  throw new PublicApiRejectedError('invalid', 'The credential could not be created as written.', {
    fieldErrors: result.error.issues.map((issue) => ({
      field: issue.path.map(String).join('.'),
      code: issue.code,
      message: issue.message,
    })),
  });
}
