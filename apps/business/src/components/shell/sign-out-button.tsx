/**
 * Sign out.
 *
 * A `<form>` rather than a link, because signing out is a mutation: it revokes
 * a refresh-token family. A `GET` that ended a session would be a session
 * anybody could end with a prefetch or an `<img src>`, and `next/link`
 * prefetches.
 *
 * The CSRF field is what makes it safe to be a form; `POST /api/auth/logout`
 * verifies it and clears the session either way, because "log me out" must
 * always end at logged out. A native form post to that route, not a Server
 * Action (TASK-199): the refresh token is path-scoped to `/api/auth`, so an
 * action posted at the page's path never received it and never revoked the
 * session on the API.
 */

import { getTranslations } from 'next-intl/server';
import { Button } from '@jeiger/ui';

import { CsrfField } from '@/components/csrf-field';

export async function SignOutButton(): Promise<React.JSX.Element> {
  const t = await getTranslations('app');

  return (
    <form method="post" action="/api/auth/logout">
      <CsrfField />
      <Button type="submit" variant="ghost" size="sm">
        {t('signOut')}
      </Button>
    </form>
  );
}
