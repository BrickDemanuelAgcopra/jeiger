/**
 * Sign in to the dashboard.
 *
 * A Server Component that renders one Client Component, because the form is a
 * two-step state machine — password, then a second factor (`AUTH-4`) — and
 * `useActionState` is what holds the challenge between them.
 *
 * ## `?next=` is validated on the way *out*, not on the way in
 *
 * `proxy.ts` sets it to the path that was refused, which for this app is
 * usually `/b/:businessId/…`. It is read here and handed to the action, which
 * runs it through `safeReturnTo` before redirecting — an unvalidated `next` is
 * the whole of the open-redirect bug class, and the validation belongs at the
 * point of use rather than at the point of display.
 */

import type { Metadata, Route } from 'next';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';

import { SignInForm } from '@/components/auth/sign-in-form';
import { CsrfField } from '@/components/csrf-field';
import { RETURN_TO_PARAM, SIGN_UP_PATH } from '@/lib/routes';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('auth');
  // `same-origin`: `?next=` names a dashboard path, which is nobody else's
  // business, so no other origin is sent it. Not `no-referrer`: sign-in moves
  // on without reloading the page, the policy outlives this page, and under it
  // Chrome sends `Origin: null` on the dashboard's native form posts, which
  // `assertSameOrigin` refuses (sign-out then revoked nothing).
  return { title: t('title'), referrer: 'same-origin' };
}

export default async function LoginPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [params, t, tSignUp] = await Promise.all([
    searchParams,
    getTranslations('auth'),
    getTranslations('signUp'),
  ]);
  const raw = params[RETURN_TO_PARAM];
  const next = typeof raw === 'string' ? raw : undefined;

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h1 className="type-h2">{t('title')}</h1>
        <p className="text-sm text-foreground-muted">{t('subtitle')}</p>
      </div>

      {/*
       * The CSRF field is rendered on the server and passed in, because the
       * token comes from the request headers `proxy.ts` mirrored it onto — a
       * Client Component cannot read those.
       */}
      <SignInForm next={next} csrfField={<CsrfField />} />

      {/* TASK-198 (PRD §12 q1305): the way in for somebody with no account yet. */}
      <p className="text-sm">
        {tSignUp('newHere')}{' '}
        <Link href={SIGN_UP_PATH as Route} className="font-medium underline underline-offset-2">
          {tSignUp('createLink')}
        </Link>
      </p>
    </div>
  );
}
