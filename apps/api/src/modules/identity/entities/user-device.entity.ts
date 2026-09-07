/**
 * `user_devices` — the "device binding" half of PDD §15, and the rows the
 * device list of feature map §1 is rendered from.
 *
 * A device is a *label*, not a credential. Matching one grants nothing: it
 * groups a user's sessions so "log out all devices" shows something a person
 * recognises, and it is what makes a login from an unseen device worth an
 * `account.security_alert`. Everything that actually authenticates is the
 * token, which is why `device_hash` being client-influenced is not a weakness.
 *
 * `device_hash` is an HMAC of the client's installation id plus its user agent
 * (`crypto/request-fingerprint.ts`) rather than either value in the clear: the
 * pair is a browser fingerprint, and a keyed hash of it answers "same device?"
 * without the table being a fingerprint database. `ip_hash` is keyed for the
 * sharper reason that an unkeyed hash of an IPv4 address is an IPv4 address.
 *
 * The user agent *is* stored in the clear, because it is the part the device
 * list exists to show — "Chrome on Windows" is the whole point of the row.
 */

import { Column, CreateDateColumn, Entity, Index, PrimaryColumn } from 'typeorm';
import type { ClientPlatform } from '@jeiger/contracts';

@Entity({ name: 'user_devices' })
@Index('user_devices_user_device_key', ['userId', 'deviceHash'], { unique: true })
export class UserDevice {
  @PrimaryColumn({ type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  /** `HMAC-SHA256(deviceKey, installationId ‖ userAgent)`, hex. */
  @Column({ name: 'device_hash', type: 'text' })
  deviceHash!: string;

  /** `web | ios | android`; a CHECK constraint mirrors the enum. Client-stated. */
  @Column({ type: 'text', nullable: true })
  platform!: ClientPlatform | null;

  /** Trimmed to 300 characters — a label, not a fingerprint. */
  @Column({ name: 'user_agent', type: 'text', nullable: true })
  userAgent!: string | null;

  /**
   * Keyed hash of the IP the device was last seen from.
   *
   * Never rendered back, in any form: PDD §15 makes location history
   * conditional on a lawful basis, which P12 implements. This exists so a
   * support agent can tell "same network" from "somewhere else" during an
   * account-takeover report, and for nothing else.
   */
  @Column({ name: 'ip_hash', type: 'text', nullable: true })
  ipHash!: string | null;

  @CreateDateColumn({ name: 'first_seen_at', type: 'timestamptz' })
  firstSeenAt!: Date;

  /**
   * Touched on every login and every refresh. Not an `@UpdateDateColumn`: it
   * has to be settable by the session code at the moment of use rather than
   * whenever any column of the row happens to change.
   */
  @Column({ name: 'last_seen_at', type: 'timestamptz', default: () => 'now()' })
  lastSeenAt!: Date;
}
