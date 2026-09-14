/**
 * Every read and write of `event_integration_connections` (`EVT-8`, `EVT-9`).
 * Rows carry ciphertext only; `IntegrationConnections` is the one reader that
 * opens them.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, MoreThan, type EntityManager } from 'typeorm';
import type { EventIntegrationProvider } from '@jeiger/contracts';

import { IntegrationConnectionRow } from '../entities/event-calendar.entity.js';

export interface ConnectionTokens {
  readonly accessTokenEncrypted: Buffer;
  readonly refreshTokenEncrypted: Buffer | null;
  readonly accessExpiresAt: Date | null;
  readonly scopes: string[];
}

@Injectable()
export class IntegrationConnectionStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  private repository(manager?: EntityManager) {
    return (manager ?? this.dataSource.manager).getRepository(IntegrationConnectionRow);
  }

  async find(
    userId: string,
    provider: EventIntegrationProvider,
  ): Promise<IntegrationConnectionRow | undefined> {
    return (await this.repository().findOne({ where: { userId, provider } })) ?? undefined;
  }

  async listFor(userId: string): Promise<IntegrationConnectionRow[]> {
    return this.repository().find({ where: { userId }, order: { provider: 'ASC' } });
  }

  /** Connect, or reconnect: one row per person per provider, replaced whole. */
  async upsert(
    userId: string,
    provider: EventIntegrationProvider,
    tokens: ConnectionTokens,
  ): Promise<void> {
    await this.dataSource.manager.query(
      `INSERT INTO event_integration_connections
         (user_id, provider, status, access_token_encrypted, refresh_token_encrypted,
          access_expires_at, scopes, last_error)
       VALUES ($1, $2, 'active', $3, $4, $5, $6, NULL)
       ON CONFLICT (user_id, provider) DO UPDATE
         SET status = 'active',
             access_token_encrypted = EXCLUDED.access_token_encrypted,
             refresh_token_encrypted = EXCLUDED.refresh_token_encrypted,
             access_expires_at = EXCLUDED.access_expires_at,
             scopes = EXCLUDED.scopes,
             last_error = NULL,
             updated_at = now()`,
      [
        userId,
        provider,
        tokens.accessTokenEncrypted,
        tokens.refreshTokenEncrypted,
        tokens.accessExpiresAt,
        tokens.scopes,
      ],
    );
  }

  /** A refresh's result. Keeps the refresh token when the provider sent none. */
  async storeRefreshed(id: string, tokens: ConnectionTokens): Promise<void> {
    await this.repository().update(
      { id },
      {
        accessTokenEncrypted: tokens.accessTokenEncrypted,
        ...(tokens.refreshTokenEncrypted === null
          ? {}
          : { refreshTokenEncrypted: tokens.refreshTokenEncrypted }),
        accessExpiresAt: tokens.accessExpiresAt,
        ...(tokens.scopes.length === 0 ? {} : { scopes: tokens.scopes }),
        status: 'active',
        lastError: null,
      },
    );
  }

  async markError(id: string, reason: string): Promise<void> {
    await this.repository().update({ id }, { status: 'error', lastError: reason.slice(0, 100) });
  }

  async delete(
    userId: string,
    provider: EventIntegrationProvider,
    manager?: EntityManager,
  ): Promise<boolean> {
    const result = await this.repository(manager).delete({ userId, provider });
    return (result.affected ?? 0) > 0;
  }

  async deleteFor(userId: string, manager: EntityManager): Promise<number> {
    const result = await this.repository(manager).delete({ userId });
    return result.affected ?? 0;
  }

  /** The nightly reconciliation's keyset walk over active connections of one provider. */
  async activeUserIds(
    provider: EventIntegrationProvider,
    afterUserId: string | null,
    limit: number,
  ): Promise<string[]> {
    const rows = await this.repository().find({
      select: { userId: true },
      where: {
        provider,
        status: 'active',
        ...(afterUserId === null ? {} : { userId: MoreThan(afterUserId) }),
      },
      order: { userId: 'ASC' },
      take: limit,
    });
    return rows.map((row) => row.userId);
  }
}
