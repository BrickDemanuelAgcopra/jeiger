'use server';

/**
 * The account-level settings this dashboard owns: the language it is drawn in.
 *
 * ## The language is a cookie, not a profile field
 *
 * `PROF-*` has no "dashboard language" and inventing one would be inventing a
 * requirement. What the prompt asks for is that a business can read their own
 * dashboard in their own language, and a cookie does that for the surface it is
 * about — `jg_locale`, shared with the consumer app, so somebody who chose
 * Spanish on their public page is not asked again here.
 *
 * The trade is stated rather than hidden: it is **per browser**, so signing in
 * on a phone starts from `Accept-Language` again. Putting it on the account
 * needs a profile field an administrator has defined, which is `TAX-1`'s
 * catalogue and not this task's. PRD §12 carries it.
 */

import { revalidatePath } from 'next/cache';
import { cookies } from 'next/headers';

import { failure, success, type ActionResult } from '@/actions/action-result';
import { authoriseAccount } from '@/actions/guard';
import { cookiesAreSecure, LOCALE_COOKIE, readableFlags } from '@/lib/cookies';
import { isLocale } from '@/i18n/locales';
import { siteUrl } from '@/lib/server/env';

/** A year: a language preference is not a thing anybody wants re-asked. */
const LOCALE_MAX_AGE_SECONDS = 31_536_000;

export async function setLocaleAction(
  _previous: ActionResult<{ locale: string }> | undefined,
  form: FormData,
): Promise<ActionResult<{ locale: string }>> {
  /*
   * Guarded like any other mutation even though it writes nothing but a
   * cookie. A cross-origin post that could change what language somebody's
   * dashboard renders in is a small thing, and "small enough to skip the
   * guard" is how the next one gets skipped too.
   */
  const allowed = await authoriseAccount(form);
  if (!allowed.ok) return allowed;

  const value = String(form.get('locale') ?? '');
  if (!isLocale(value)) {
    return failure('That is not a language this dashboard has been translated into.', {
      fieldErrors: [{ path: 'locale', code: 'unsupported', message: 'Unsupported language.' }],
      code: 'validation_failed',
    });
  }

  const store = await cookies();
  store.set(
    LOCALE_COOKIE,
    value,
    readableFlags({ secure: cookiesAreSecure(siteUrl()), maxAge: LOCALE_MAX_AGE_SECONDS }),
  );

  // Every screen's copy comes from the catalogue this just changed, so the
  // whole tree is stale rather than one route.
  revalidatePath('/', 'layout');
  return success({ locale: value });
}
