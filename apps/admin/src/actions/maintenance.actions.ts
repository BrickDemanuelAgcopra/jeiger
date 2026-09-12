'use server';

/**
 * Maintenance mode (feature map §38 "maintenance mode", §40 System ▸
 * Maintenance).
 *
 * ## It is a config write, and it still gets its own action
 *
 * `maintenance.enabled` is an ordinary `config` row and
 * {@link setConfigAction} could write it. It has its own action because it is
 * the one control in this console that takes the **whole platform** offline for
 * everybody outside `maintenance.allowed_roles`, and a screen whose "on" switch
 * shares a code path with "change the RPS best-of" is a screen where the two
 * read as equally routine.
 *
 * Concretely, this action does three things the generic editor does not:
 *
 * 1. **Requires the operator to type the word**, so turning the platform off is
 *    never a stray click on a toggle.
 * 2. **Writes at `global` and says so.** The key's scope is `brand`, so a brand
 *    override is possible — but "maintenance mode" with an unstated scope is
 *    the kind of ambiguity that ends with an operator believing the platform is
 *    down when one brand is.
 * 3. **Refuses to turn it on while the caller's own roles are outside
 *    `maintenance.allowed_roles`**, which is the lock-yourself-out case.
 *
 * The audit row is the same one `ConfigStore.set` always writes, inside the
 * same transaction as the change.
 */

import { revalidatePath } from 'next/cache';
import { CONFIG_SCOPE_GLOBAL, parseConfigValue } from '@jeiger/contracts';

import { failure, success, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import { MAINTENANCE_CONFIRMATION } from '@/lib/maintenance';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { currentSession } from '@/lib/server/roles';

export interface MaintenanceResult {
  readonly enabled: boolean;
}

/** Turn maintenance mode on or off, platform-wide. */
export async function setMaintenanceAction(
  _previous: ActionResult<MaintenanceResult> | undefined,
  form: FormData,
): Promise<ActionResult<MaintenanceResult>> {
  const guard = await authorise(form, 'permission.config.edit');
  if (!guard.ok) return guard;

  const enabled = form.get('enabled') === 'on';

  if (enabled) {
    const typed = String(form.get('confirm') ?? '').trim();
    if (typed !== MAINTENANCE_CONFIRMATION) {
      return failure(`Type ${MAINTENANCE_CONFIRMATION} to take the platform offline.`, {
        fieldErrors: [{ path: 'confirm', code: 'invalid', message: 'This does not match.' }],
        code: 'validation_failed',
      });
    }

    const locked = await wouldLockOut(form, guard.auth.token);
    if (locked !== undefined) return locked;
  }

  // Through the catalogue's own schema, like every other config write — it is a
  // boolean, and going round the validator for the easy case is how the next
  // key added here goes round it too.
  const validated = parseConfigValue('maintenance.enabled', enabled);
  if (!validated.success) return failure('That value is not valid for maintenance mode.');

  try {
    await apiFetch({
      method: 'PUT',
      path: '/admin/config/maintenance.enabled',
      body: { scope: CONFIG_SCOPE_GLOBAL, value: validated.data },
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });

    revalidatePath('/system/maintenance');
    revalidatePath('/system/audit-logs');
    return success({ enabled });
  } catch (error) {
    if (error instanceof ApiError) {
      return failure(error.envelope.message, { fieldErrors: error.fieldErrors, code: error.code });
    }
    return failure('Maintenance mode could not be changed.');
  }
}

/**
 * The lock-yourself-out check.
 *
 * `maintenance.allowed_roles` defaults to `['super_admin']`, so an operator
 * holding any other internal role who turns maintenance on loses the console
 * they turned it on from — and the only way back is `psql`. The check reads the
 * *current* value of that key rather than assuming the default, because an
 * administrator may have widened it.
 *
 * It fails **open** when the key cannot be read, which is the one place in this
 * app that direction is right: refusing to enable maintenance mode because a
 * safety check could not answer would block the button during exactly the kind
 * of incident it exists for. The API still refuses the write if the operator
 * lacks `permission.config.edit`.
 */
async function wouldLockOut(
  form: FormData,
  token: string,
): Promise<ActionResult<never> | undefined> {
  const session = await currentSession();
  if (session === undefined) return undefined;

  let allowed: readonly string[];
  try {
    const setting = await apiFetch<{
      default?: unknown;
      rows: { scope: string; value: unknown }[];
    }>({
      path: '/admin/config/maintenance.allowed_roles',
      accessToken: token,
      forward: await forwardedFromHeaders(),
    });

    const row = setting.rows.find((candidate) => candidate.scope === CONFIG_SCOPE_GLOBAL);
    const value = row === undefined ? setting.default : row.value;
    if (!Array.isArray(value)) return undefined;
    allowed = value.filter((entry): entry is string => typeof entry === 'string');
  } catch {
    // See the note above: open, deliberately.
    return undefined;
  }

  if (session.roles.some((role) => allowed.includes(role))) return undefined;

  // `override` lets somebody do it anyway, having been told. Removing the
  // escape hatch entirely would mean a platform that cannot be taken offline by
  // the person on call unless they happen to be a Super Admin.
  if (form.get('override') === 'on') return undefined;

  return failure(
    `None of your roles are in maintenance.allowed_roles (${allowed.join(', ') || 'none'}), so ` +
      'turning this on would lock you out of this console. Widen that setting first, or tick the ' +
      'override to proceed anyway.',
    { code: 'forbidden' },
  );
}
