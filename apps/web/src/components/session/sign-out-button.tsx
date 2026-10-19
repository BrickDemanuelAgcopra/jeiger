'use client';

/**
 * Sign out.
 *
 * A `<form>` posting to a Server Action rather than a button calling `fetch`,
 * for two reasons:
 *
 * 1. **It works without JavaScript.** Signing out is the one action that must
 *    never depend on a script having loaded — somebody on a shared computer
 *    pressing it needs it to work, not to fail silently.
 * 2. **It is a POST.** A sign-out link would be a `GET` that changes state,
 *    which means a prefetcher, a link scanner or an `<img src>` in an email
 *    could trigger it.
 *
 * The action clears the cookies whatever the API says — "log me out" must
 * always end at "you are logged out", which is the rule the API's own logout
 * endpoint states for itself.
 */

import { useTranslations } from 'next-intl';
import { Button } from '@jeiger/ui';

import { logoutAction } from '@/actions/auth.actions';
import { CsrfField } from '@/components/forms/form-parts';

export function SignOutButton({
  csrf,
  className,
}: {
  readonly csrf: string;
  /** Lets a menu line the button up with the links above it. */
  readonly className?: string;
}): React.JSX.Element {
  const t = useTranslations('nav');

  return (
    <form action={logoutAction}>
      <CsrfField token={csrf} />
      <Button type="submit" variant="ghost" className={className}>
        {t('signOut')}
      </Button>
    </form>
  );
}
