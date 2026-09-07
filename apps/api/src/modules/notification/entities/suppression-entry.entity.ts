/**
 * `suppression_list` — addresses JEIGER must not send to, whatever a template or
 * a preference says (`NOT-1`, feature map §32 "suppression list", compliance).
 *
 * Keyed by **(channel, address_hash)**. One entry per destination per channel: a
 * phone number that unsubscribed from SMS has not unsubscribed from email, and
 * conflating the two would either over-suppress (a user stops receiving their
 * receipts) or under-suppress (a complaint keeps getting mail, which is what
 * gets a sending domain blocklisted).
 *
 * **The address itself is never stored.** `address_hash` is a SHA-256 of the
 * normalised destination and the table has no plaintext column. Everything this
 * list is for — "is this address suppressed?", "record the bounce this webhook
 * reported" — is a lookup by exact address, which a hash answers, so storing the
 * address would add a PII column that has to be encrypted, rotated and erased
 * (AUTH-8) to buy nothing. The cost is that the Super Admin cannot browse the
 * list by address; they can check one, which is the question that gets asked.
 * Recorded as PRD §12 question 15.
 *
 * `expires_at` exists because not every suppression is permanent: a soft bounce
 * ("mailbox full") should lapse, while a complaint or a hard bounce should not.
 * `null` means permanent.
 */

import { Column, CreateDateColumn, Entity, PrimaryColumn } from 'typeorm';
import type { NotificationChannel, SuppressionReason } from '@jeiger/contracts';

@Entity({ name: 'suppression_list' })
export class SuppressionEntry {
  /** `email | sms | push | inbox`; a CHECK constraint mirrors the enum. */
  @PrimaryColumn({ type: 'text' })
  channel!: NotificationChannel;

  /** Lower-case hex SHA-256 of the normalised address. Never the address. */
  @PrimaryColumn({ name: 'address_hash', type: 'text' })
  addressHash!: string;

  /** `bounce | complaint | unsubscribe | manual`; CHECK-constrained. */
  @Column({ type: 'text' })
  reason!: SuppressionReason;

  /**
   * The template an unsubscribe came from, when it came from a link. Kept as
   * provenance for a support question ("which email did I unsubscribe from?"),
   * never as a scope: an unsubscribe suppresses the address, not one template.
   */
  @Column({ name: 'source_template_key', type: 'text', nullable: true })
  sourceTemplateKey!: string | null;

  /** `null` is permanent. A soft bounce sets a date; a complaint does not. */
  @Column({ name: 'expires_at', type: 'timestamptz', nullable: true })
  expiresAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
