'use client';

/**
 * Sign out.
 *
 * A native `<form method="post">` to `POST /api/auth/logout` rather than a
 * button calling `fetch`, for two reasons:
 *
 * 1. **It works without JavaScript.** Signing out is the one action that must
 *    never depend on a script having loaded — somebody on a shared computer
 *    pressing it needs it to work, not to fail silently.
 * 2. **It is a POST.** A sign-out link would be a `GET` that changes state,
 *    which means a prefetcher, a link scanner or an `<img src>` in an email
 *    could trigger it.
 *
 * The route clears the cookies whatever the API says — "log me out" must
 * always end at "you are logged out", which is the rule the API's own logout
 * endpoint states for itself.
 *
 * Not a Server Action (TASK-199): the refresh token is path-scoped to
 * `/api/auth`, so an action posted at the page's path never received it and
 * never revoked the session on the API.
 */

import { useTranslations } from 'next-intl';
import { Button } from '@jeiger/ui';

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
    <form method="post" action="/api/auth/logout">
      <CsrfField token={csrf} />
      <Button type="submit" variant="ghost" className={className}>
        {t('signOut')}
      </Button>
    </form>
  );
}
