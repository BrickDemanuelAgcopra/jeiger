/**
 * `conversation_participants` — `SOC-1`'s "read state, archive, mute, leave".
 *
 * One row per person per conversation, and every column on it is that person's
 * own view. That is the distinction this table exists to hold: a business
 * marking a thread `archived` is a CRM state the whole team sees
 * (`conversations.status`), and one person archiving a group chat is not.
 *
 * `lastReadAt` is a **cursor, not a counter**. A stored unread count and a read
 * cursor are two facts that can disagree, and only the cursor is one a client
 * can prove; the count is derived by comparing it to the conversation's
 * `lastMessageAt`.
 *
 * `leftAt` is a timestamp rather than a delete, because the messages this
 * person sent stay in the thread and a reader has to be able to resolve the
 * sender against something.
 */

import { Column, CreateDateColumn, Entity, Index, PrimaryColumn } from 'typeorm';
import type { ConversationParticipantRole } from '@jeiger/contracts';

@Entity({ name: 'conversation_participants' })
/** Every conversation one person is in — the authorization half of an inbox read. */
@Index('conversation_participants_user_idx', ['userId'])
export class ConversationParticipantRow {
  @PrimaryColumn({ name: 'conversation_id', type: 'uuid' })
  conversationId!: string;

  @PrimaryColumn({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @Column({ type: 'text', default: 'member' })
  role!: ConversationParticipantRole;

  @Column({ name: 'last_read_at', type: 'timestamptz', nullable: true })
  lastReadAt!: Date | null;

  /** The message the cursor was set from, so a client can anchor a "new" divider. */
  @Column({ name: 'last_read_message_id', type: 'uuid', nullable: true })
  lastReadMessageId!: string | null;

  @Column({ name: 'archived_at', type: 'timestamptz', nullable: true })
  archivedAt!: Date | null;

  /**
   * Muted until this instant. `null` means not muted; a far-future value is how
   * "mute forever" is expressed, so there is one column rather than a boolean
   * and a timestamp that can contradict each other.
   */
  @Column({ name: 'muted_until', type: 'timestamptz', nullable: true })
  mutedUntil!: Date | null;

  @Column({ name: 'left_at', type: 'timestamptz', nullable: true })
  leftAt!: Date | null;

  @CreateDateColumn({ name: 'joined_at', type: 'timestamptz' })
  joinedAt!: Date;
}
