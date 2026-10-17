/**
 * The first production Super Admin (prod operator ruling R2, 2026-10-17;
 * PRD §12, ADR-048), as a function of narrow ports so it is unit-testable.
 * `bootstrap-super-admin.ts` is the entry that boots `api-core`'s root and
 * hands it the real ones.
 *
 * Production has no staging seed (ADR-048 refuses it three ways), so on a new
 * database nobody holds a role that may grant one, and the admin console, which
 * asks `permission.role.assign`, cannot be used to make the first. This is the
 * one way in that is not a hand-written `INSERT`:
 *
 *  - it takes an **existing** account by its email address (the blind index,
 *    `UserStore.findByEmail`: nothing here decrypts or lists anybody);
 *  - it grants `super_admin` through `RbacService.bootstrapSuperAdmin`, which is
 *    `RbacService.grant`, the console's service, under a lock and **refused
 *    once anybody holds a role carrying `permission.role.assign`**;
 *  - the grant's `admin_audit` row names no person and carries
 *    `actor: "bootstrap"` and the operator's note;
 *  - it prints the account id and the role, and nothing else.
 */

import type { RoleAssignment } from '@jeiger/contracts';

export interface BootstrapPorts {
  /** The account id for an address, or `null`. */
  readonly accountIdByEmail: (email: string) => Promise<string | null>;
  readonly bootstrapSuperAdmin: (userId: string, note: string) => Promise<RoleAssignment>;
}

export interface BootstrapArgs {
  readonly email: string;
  readonly note: string;
}

export const BOOTSTRAP_USAGE =
  'usage: identity:bootstrap-super-admin --email <an existing account> --note "<who runs this, and why>"';

/** `--email x --note y`, both required, nothing else. */
export function parseBootstrapArgs(argv: readonly string[]): BootstrapArgs {
  let email = '';
  let note = '';
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (value === undefined) throw new Error(BOOTSTRAP_USAGE);
    if (flag === '--email') email = value.trim();
    else if (flag === '--note') note = value.trim();
    else throw new Error(`unknown argument ${flag ?? ''}. ${BOOTSTRAP_USAGE}`);
  }
  if (email.length === 0 || note.length === 0) throw new Error(BOOTSTRAP_USAGE);
  return { email, note };
}

/** The one line the command prints: the account and the role, nothing else. */
export async function bootstrap(ports: BootstrapPorts, args: BootstrapArgs): Promise<string> {
  const userId = await ports.accountIdByEmail(args.email);
  // The address is not echoed back: what was typed is on the operator's screen.
  if (userId === null) throw new Error('No account has that email address. Sign up first.');
  const assignment = await ports.bootstrapSuperAdmin(userId, args.note);
  return `user ${assignment.userId} role ${assignment.role}`;
}
