/**
 * The paths the API actually emails.
 *
 * `AUTH_LINK_PATHS` mints `<web_base_url>/auth/verify-email/<token>` — a **path
 * segment**, deliberately: "a path segment rather than a query parameter". P28
 * built `/verify-email?token=` and `/password/reset?token=`, so every emailed
 * link 404s. These routes serve the paths that are actually sent and hand the
 * token to the same component the query-parameter page uses; that page stays,
 * because the app links to it itself (the "resend" flow lands there).
 */

import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import VerifyEmailPage from '../../../verify-email/page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('auth.verifyEmail');
  return { title: t('title'), robots: { index: false, follow: false } };
}

export default async function VerifyEmailByPath({
  params,
}: {
  readonly params: Promise<{ token: string }>;
}): Promise<React.JSX.Element> {
  const { token } = await params;
  // The same page, handed the token the way it already knows how to read one.
  return VerifyEmailPage({ searchParams: Promise.resolve({ token }) });
}
