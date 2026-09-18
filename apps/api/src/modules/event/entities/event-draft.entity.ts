/**
 * `event_drafts` — `HOME-4`'s pre-fill (PDD §7 step 5).
 *
 * The migration's header carries the argument for the table existing at all;
 * this is the mapping. Two columns are worth a note.
 *
 * `themeProductIds` is a `uuid[]` rather than a child table, and the reason is
 * that it is not yet a relationship: `event_themes` is the many-to-many PDD
 * §5.3 writes, it is keyed by an event, and there is no event until P43
 * converts this row. An array in a draft that is read once and thrown away is
 * the right weight; a join table would be a second thing to keep in step with
 * the one P43 is going to write anyway.
 *
 * `convertedEventId` is what makes a draft a record rather than a scratchpad.
 * P43 stamps it and the row stays, so "which card did this event come from"
 * survives — `HOME-6` asks for events per product and P43's
 * `events.created_from_product_id` is the other half of that answer.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { EventDraftType } from '@jeiger/contracts';

@Entity({ name: 'event_drafts' })
/** "My unfinished drafts", newest first. */
@Index('event_drafts_owner_created_idx', ['createdBy', 'createdAt'])
export class EventDraftRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  /** The account that tapped Create Event. No `REFERENCES users` — see the migration. */
  @Column({ name: 'created_by', type: 'uuid' })
  createdBy!: string;

  @Column({ type: 'text' })
  type!: EventDraftType;

  /**
   * `events.created_from_product_id`, once P43 writes the event. Null on a
   * *Suggest a Date* draft that names a match and no product (P69).
   */
  @Column({ name: 'from_product_id', type: 'uuid', nullable: true })
  fromProductId!: string | null;

  /** Seeds `event_themes` on conversion. One entry today; see the header. */
  @Column({ name: 'theme_product_ids', type: 'uuid', array: true, default: () => `'{}'::uuid[]` })
  themeProductIds!: string[];

  /** The theme's business, when it is venue-capable. Null otherwise. */
  @Column({ name: 'venue_business_id', type: 'uuid', nullable: true })
  venueBusinessId!: string | null;

  /** The theme's `TAX-1` category, so the form's Theme picker opens narrowed. */
  @Column({ name: 'category_id', type: 'uuid', nullable: true })
  categoryId!: string | null;

  /** The theme's currency, which any cost share is expressed in. */
  @Column({ type: 'text' })
  currency!: string;

  /** P69 · *Suggest a Date*: the match this Date Event is for. */
  @Column({ name: 'match_id', type: 'uuid', nullable: true })
  matchId!: string | null;

  /**
   * P69. The other person on that match, resolved when the draft was made;
   * conversion seeds them as the participant. Set exactly when `matchId` is.
   */
  @Column({ name: 'invitee_user_id', type: 'uuid', nullable: true })
  inviteeUserId!: string | null;

  /** Stamped by P43 when the draft becomes an event. Null while it is open. */
  @Column({ name: 'converted_event_id', type: 'uuid', nullable: true })
  convertedEventId!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
