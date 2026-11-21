/**
 * Finds accounts whose display name is their password (owner, 2026-11-21).
 *
 * A browser's suggested password filled the name box beside the password box at
 * sign-up, and the name was saved. The name lives in two places: `users`
 * (notifications and the admin console) and `profiles` (what other people see). A
 * name is a match when the account's own Argon2 hash verifies it, trimmed, so no
 * password is ever read, guessed or printed. Only account ids are reported.
 *
 * Read-only unless `--clear`, which sets each matching name to `NULL` in the
 * table it was found in. The person then sets a new name on their profile.
 */

/** One account's names and its password hash, as the query reads them. */
export interface NameRow {
  readonly userId: string;
  readonly userName: string | null;
  readonly profileName: string | null;
  readonly passwordHash: string;
}

/** Which of an account's names its password hash verifies. */
export interface NameMatch {
  readonly userId: string;
  readonly inUsers: boolean;
  readonly inProfiles: boolean;
}

export type VerifyPassword = (hash: string, candidate: string) => Promise<boolean>;

/** The candidates a name could be the password as: as stored, and trimmed. */
function candidatesOf(name: string | null): readonly string[] {
  if (name === null || name.length === 0) return [];
  const trimmed = name.trim();
  return trimmed === name || trimmed.length === 0 ? [name] : [name, trimmed];
}

async function nameIsPassword(
  name: string | null,
  hash: string,
  verify: VerifyPassword,
): Promise<boolean> {
  for (const candidate of candidatesOf(name)) {
    // oxlint-disable-next-line no-await-in-loop -- one Argon2 at a time: each takes tens of MiB
    if (await verify(hash, candidate)) return true;
  }
  return false;
}

/** Every account at least one of whose names is its password. */
export async function findNamesRevealingPasswords(
  rows: readonly NameRow[],
  verify: VerifyPassword,
): Promise<readonly NameMatch[]> {
  const matches: NameMatch[] = [];
  for (const row of rows) {
    // oxlint-disable-next-line no-await-in-loop -- one Argon2 at a time: each takes tens of MiB
    const inUsers = await nameIsPassword(row.userName, row.passwordHash, verify);
    // The same text needs no second Argon2 run.
    const inProfiles =
      row.profileName !== null && row.profileName === row.userName
        ? inUsers
        : // oxlint-disable-next-line no-await-in-loop -- one Argon2 at a time
          await nameIsPassword(row.profileName, row.passwordHash, verify);
    if (inUsers || inProfiles) matches.push({ userId: row.userId, inUsers, inProfiles });
  }
  return matches;
}

/** `--clear` is the only flag; anything else is refused so a typo cannot write. */
export function parseNamesArgs(argv: readonly string[]): { readonly clear: boolean } {
  const unknown = argv.filter((arg) => arg !== '--clear');
  if (unknown.length > 0) throw new Error(`unknown argument(s): ${unknown.join(' ')}`);
  return { clear: argv.includes('--clear') };
}
