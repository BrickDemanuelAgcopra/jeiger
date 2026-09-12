/**
 * Sign out.
 *
 * A `<form>` rather than a link, because signing out is a mutation: it revokes
 * a refresh-token family. A `GET` that ended a session would be a session
 * anybody could end with a prefetch or an `<img src>`, and `next/link`
 * prefetches.
 *
 * The CSRF field is what makes it safe to be a form; `signOutAction` verifies
 * it and redirects either way, because "log me out" must always end at logged
 * out.
 */

import { getTranslations } from 'next-intl/server';
import { Button } from '@jeiger/ui';

import { CsrfField } from '@/components/csrf-field';
import { signOutAction } from '@/actions/session.actions';

export async function SignOutButton(): Promise<React.JSX.Element> {
  const t = await getTranslations('app');

  return (
    <form action={signOutAction}>
      <CsrfField />
      <Button type="submit" variant="ghost" size="sm">
        {t('signOut')}
      </Button>
    </form>
  );
}
