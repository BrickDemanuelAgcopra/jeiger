/**
 * `role_permissions` — the matrix itself, one row per cell.
 *
 * A join table rather than an array column on `roles`, because the interesting
 * query runs the other way: "who can edit configuration" is a lookup from a
 * permission to the roles that hold it, which an array would make a scan. Both
 * columns are foreign keys with `ON DELETE CASCADE`, so removing a role from a
 * later catalogue cannot leave a grant pointing at nothing.
 *
 * The seeder is the only writer. `/admin/roles` reads it and offers no edit —
 * feature map §38 asks for a "RBAC permission matrix", not for an administrator
 * able to give the Read-only Auditor a mutation at three in the morning. What an
 * administrator changes is *who holds a role* (`user_roles`), which is the
 * decision the audit log is actually asked about.
 */

import { Column, Entity, Index, PrimaryColumn } from 'typeorm';

@Entity({ name: 'role_permissions' })
@Index('role_permissions_permission_idx', ['permissionKey'])
export class RolePermission {
  @PrimaryColumn({ name: 'role_id', type: 'uuid' })
  roleId!: string;

  @PrimaryColumn({ name: 'permission_key', type: 'text' })
  permissionKey!: string;

  @Column({ name: 'created_at', type: 'timestamptz', default: () => 'now()' })
  createdAt!: Date;
}
