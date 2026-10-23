'use server';

/**
 * The Global Settings console's writes (`CFG-1`, `CFG-2`, feature map §38).
 *
 * P31's second acceptance criterion runs through here: editing a value must
 * produce an audit row the viewer shows with both sides of the diff.
 * `ConfigStore.set` writes the row and calls `AuditService.record` **inside the
 * same transaction**, so a change that committed without its audit row is not a
 * state this platform can reach.
 *
 * ## The value is parsed against the key's own schema, here and at the API
 *
 * `parseConfigValue` is the catalogue's validator — `packages/contracts/src/
 * config-keys.ts` is the only place a key, its schema and its default exist —
 * so the editor refuses `rps.best_of = 4` with the catalogue's own reason
 * ("best_of must be odd so a match cannot draw") rather than with a 422 the
 * operator has to interpret.
 *
 * The API validates again regardless. This is not a second source of truth: it
 * is the same function, called earlier, so the message is better.
 *
 * ## Every write names its scope
 *
 * A key resolves brand > plan > region > global, so "set this to 5" is not a
 * complete instruction. The form always carries a scope and this action never
 * defaults it silently — an operator who meant `region:GB` and wrote `global`
 * should see which one they wrote in the audit row, and they do.
 *
 * ## Neither action revalidates Global Settings
 *
 * A Server Action that calls `revalidatePath` answers with the whole current
 * page re-rendered, and Global Settings is ~600 rows: one save cost 16 s on a
 * hosted CI runner (TASK-161). Each action answers with what it changed instead
 * ({@link ConfigWriteResult}) and the row applies it; the audit viewer and the
 * "history" link are dynamic reads made fresh on their own visit. A smaller
 * screen that shows what the value decides asks for a `refresh()`.
 */

import { refresh } from 'next/cache';
import { ConfigScopeTokenSchema, configKey, parseConfigValue } from '@jeiger/contracts';

import { failure, success, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import type { ConfigWriteResult } from '@/lib/config-rows';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import type { ConfigSetting } from '@/lib/server/config';

export type { ConfigWriteResult };

/** Write one value at one scope. */
export async function setConfigAction(
  _previous: ActionResult<ConfigWriteResult> | undefined,
  form: FormData,
): Promise<ActionResult<ConfigWriteResult>> {
  const guard = await authorise(form, 'permission.config.edit');
  if (!guard.ok) return guard;

  const key = String(form.get('key') ?? '');
  const definition = configKey(key);
  if (definition === undefined) return failure('That is not a catalogued configuration key.');

  const scope = ConfigScopeTokenSchema.safeParse(form.get('scope'));
  if (!scope.success) {
    return failure('That is not a scope this key can be set at.', {
      fieldErrors: [
        {
          path: 'scope',
          code: 'invalid',
          message: 'Expected `global`, `region:XX`, `plan:…` or `brand:…`.',
        },
      ],
      code: 'validation_failed',
    });
  }

  const raw = readJsonValue(form.get('value'));
  if (raw.ok === false) {
    return failure('The value must be JSON — a number, a string in quotes, a list or an object.', {
      fieldErrors: [{ path: 'value', code: 'invalid', message: 'Could not be read as JSON.' }],
      code: 'validation_failed',
    });
  }

  /*
   * The catalogue's own schema, which is where the *reason* lives. Its message
   * is the one worth showing: "best_of must be odd so a match cannot draw" tells
   * an operator what to type next, and "Invalid input" does not.
   */
  const validated = parseConfigValue(key, raw.value);
  if (!validated.success) {
    return failure(validated.error.issues[0]?.message ?? 'That value is not valid for this key.', {
      fieldErrors: [
        {
          path: 'value',
          code: 'invalid',
          message: validated.error.issues[0]?.message ?? 'Not valid for this key.',
        },
      ],
      code: 'validation_failed',
    });
  }

  try {
    // The `PUT` answers with the key's setting, every scope's row included.
    const answer = await apiFetch<ConfigSetting>({
      method: 'PUT',
      path: `/admin/config/${encodeURIComponent(key)}`,
      body: { scope: scope.data, value: validated.data },
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });

    refreshIfAsked(form);
    return success({ kind: 'set', key, scope: scope.data, rows: answer.rows });
  } catch (error) {
    return apiFailure(error, 'That setting could not be saved.');
  }
}

/**
 * Remove one override.
 *
 * The key stays readable: the catalogue default is underneath every row, and
 * `global` is not a special case. The exception is a key the catalogue declares
 * no default for — `requiresAdministratorValue` — where removing the last row
 * makes the next read throw, so the screen warns before offering the button.
 */
export async function clearConfigAction(
  _previous: ActionResult<ConfigWriteResult> | undefined,
  form: FormData,
): Promise<ActionResult<ConfigWriteResult>> {
  const guard = await authorise(form, 'permission.config.edit');
  if (!guard.ok) return guard;

  const key = String(form.get('key') ?? '');
  if (configKey(key) === undefined) return failure('That is not a catalogued configuration key.');

  const scope = ConfigScopeTokenSchema.safeParse(form.get('scope'));
  if (!scope.success) return failure('That is not a scope this key can be set at.');

  try {
    await apiFetch({
      method: 'DELETE',
      path: `/admin/config/${encodeURIComponent(key)}?scope=${encodeURIComponent(scope.data)}`,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });

    refreshIfAsked(form);
    return success({ kind: 'cleared', key, scope: scope.data });
  } catch (error) {
    return apiFailure(error, 'That override could not be removed.');
  }
}

/**
 * Re-render the page the row is on, when its screen asked (`refresh=1`).
 *
 * A screen showing a slice of the catalogue beside what the slice decides —
 * Dating's explained view, Ordering's provider list — must show the new value
 * there too. Global Settings, which is only rows, never asks: that re-render
 * is the 600-row one this file avoids.
 */
function refreshIfAsked(form: FormData): void {
  if (form.get('refresh') === '1') refresh();
}

/**
 * The textarea's text as JSON.
 *
 * A bare word is accepted as a string, because `maintenance.message` is a
 * sentence and making somebody wrap it in quotes to save it would be a trap
 * they fall into once per message. Everything else must be well-formed JSON, so
 * `[1,2]` is a list rather than the string `"[1,2]"`.
 */
function readJsonValue(
  value: FormDataEntryValue | null,
): { ok: true; value: unknown } | { ok: false } {
  if (typeof value !== 'string') return { ok: false };

  const text = value.trim();
  if (text.length === 0) return { ok: true, value: '' };

  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    // Not JSON. If it could not plausibly have been meant as JSON — it starts
    // with none of `{ [ " - 0-9 t f n` — read it as the string it looks like.
    return /^[[{"\-\d]|^(true|false|null)$/u.test(text) ? { ok: false } : { ok: true, value: text };
  }
}

/** An API refusal as a failure the form can render. */
function apiFailure(error: unknown, fallback: string): ActionResult<never> {
  if (error instanceof ApiError) {
    return failure(error.envelope.message, { fieldErrors: error.fieldErrors, code: error.code });
  }
  return failure(fallback);
}
