/**
 * `user_roles(user_id, role_id, scope_id NULL)` — the P13 prompt's shape, plus
 * feature map §38's three business-team columns.
 *
 * **`scope_id NULL` means every scope.** An internal role has no subject —
 * "Super Admin of nothing in particular" is what platform-wide means — and
 * reading NULL as a wildcard is what lets `RbacService.can(userId, permission,
 * businessId)` answer for a Super Admin without a special case anywhere in the
 * resolver. Every non-internal grant names its business, group or network.
 *
 * **There is no foreign key on `scope_id`.** It points at four different tables
 * depending on the role's scope, and three of them (`businesses`, `groups`,
 * networks) are built by P19, P42 and P100. A polymorphic reference cannot be
 * constrained by the database, so the constraint that *is* enforced is the one
 * that matters — the grant itself has to be made by somebody holding
 * `permission.team.manage` **at that scope** or `permission.role.assign`
 * platform-wide, so a row naming a business that does not exist can only be
 * created by somebody who could have created it for a real one.
 *
 * **`job_title`, `location_ids` and `modules` are §38's business-team columns**
 * ("team invite/remove, location access, job title, per-module access"). They
 * live here rather than on a separate `business_team_members` table because
 * they describe *this grant*: the same person can hold Manager on one business
 * with two locations and Analyst on another, and a second table would have to
 * re-key on the same three columns to say so. Empty `location_ids` means every
 * location; empty `modules` means everything the role allows — so the role is
 * always the thing that grants and the module list only ever takes away.
 */

import { Column, Entity, Index, PrimaryColumn } from 'typeorm';

@Entity({ name: 'user_roles' })
@Index('user_roles_user_idx', ['userId'])
@Index('user_roles_role_idx', ['roleId'])
@Index('user_roles_scope_idx', ['scopeId'])
export class UserRole {
  @PrimaryColumn({ type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @Column({ name: 'role_id', type: 'uuid' })
  roleId!: string;

  /** The business, group or network this grant is about; NULL means every one. */
  @Column({ name: 'scope_id', type: 'uuid', nullable: true })
  scopeId!: string | null;

  /** Feature map §38 "job title". Business scope only; null everywhere else. */
  @Column({ name: 'job_title', type: 'text', nullable: true })
  jobTitle!: string | null;

  /** Feature map §38 "location access". Empty means every location. */
  @Column({ name: 'location_ids', type: 'uuid', array: true, default: () => `'{}'::uuid[]` })
  locationIds!: string[];

  /** Feature map §38 "per-module access". Empty means everything the role allows. */
  @Column({ type: 'text', array: true, default: () => `'{}'::text[]` })
  modules!: string[];

  /** The administrator or team manager who made the grant; null for a seed. */
  @Column({ name: 'granted_by', type: 'uuid', nullable: true })
  grantedBy!: string | null;

  @Column({ name: 'granted_at', type: 'timestamptz', default: () => 'now()' })
  grantedAt!: Date;
}
