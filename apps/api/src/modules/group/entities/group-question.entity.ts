/**
 * `group_membership_questions` — `GRP-2`'s "up to 5 membership questions".
 *
 * **The limit is not on this table.** Five is
 * `group.membership_questions_max`, a `config` row, because §10 puts "question
 * limits" in the Super Admin column — and a `CHECK` counting siblings would
 * make raising it a migration. `GroupMembershipService.setQuestions` is where
 * the number is enforced, once, against the resolved value.
 *
 * **`position` is unique per group**, so the form has an order that two
 * concurrent edits cannot make ambiguous. The whole set is replaced on every
 * write, for the reason `TopicService.assign` replaces rather than diffs: the
 * organizer is editing a list, and a diff computed by two clients at once
 * produces an order neither chose.
 *
 * A question is deleted with its group (`ON DELETE CASCADE`) and with nothing
 * else. Editing the set after people have answered leaves their answers keyed
 * by question ids that may no longer exist — which is why
 * `GroupMemberRow.answers` is presented by joining against the *current*
 * questions and dropping the rest, rather than by trusting the keys.
 */

import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

@Entity({ name: 'group_membership_questions' })
/** The form's read order, and the uniqueness the migration enforces. */
@Index('group_questions_group_position_idx', ['groupId', 'position'])
export class GroupQuestionRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'group_id', type: 'uuid' })
  groupId!: string;

  @Column({ type: 'int' })
  position!: number;

  @Column({ type: 'text' })
  prompt!: string;

  /** A required question refuses a join request that leaves it blank. */
  @Column({ type: 'boolean', default: false })
  required!: boolean;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
