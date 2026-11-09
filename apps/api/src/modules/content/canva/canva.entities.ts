/**
 * `canva_connections` and `canva_designs` (TASK-177 · `EVT-18`; migration
 * `1789012570000`, whose header lists the invariants the database holds).
 * Token columns are `CREDENTIAL_VAULT` envelopes; `CanvaService` is the one
 * reader that opens them.
 */

import type { CanvaConnectionStatus } from '@jeiger/contracts';
import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';

@Entity({ name: 'canva_connections' })
export class CanvaConnectionRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @Column({ name: 'access_token_encrypted', type: 'bytea' })
  accessTokenEncrypted!: Buffer;

  @Column({ name: 'refresh_token_encrypted', type: 'bytea' })
  refreshTokenEncrypted!: Buffer;

  @Column({ name: 'access_expires_at', type: 'timestamptz' })
  accessExpiresAt!: Date;

  @Column({ type: 'text', array: true, default: () => "'{}'" })
  scopes!: string[];

  @Column({ type: 'text', default: 'connected' })
  status!: CanvaConnectionStatus;

  @Column({ name: 'last_error', type: 'text', nullable: true })
  lastError!: string | null;

  /** The Canva account's display name, shown as "Connected as …" (migration 1789012890000). */
  @Column({ name: 'display_name', type: 'text', nullable: true })
  displayName!: string | null;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @Column({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

@Entity({ name: 'canva_designs' })
export class CanvaDesignRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @Column({ name: 'event_id', type: 'uuid' })
  eventId!: string;

  @Column({ name: 'canva_design_id', type: 'text' })
  canvaDesignId!: string;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @Column({ name: 'imported_at', type: 'timestamptz', nullable: true })
  importedAt!: Date | null;
}
