/**
 * `/account/exports/:id/:token` — redeem a data-export link (`AUTH-6`).
 *
 * `AUTH_LINK_PATHS.downloadExport` has pointed here since P12 and, like the
 * restore link, no page ever served it — so `account.data_export_ready` has
 * been mailing a 404.
 *
 * ## The signed URL is minted on render, and lasts five minutes
 *
 * `GET /me/account/exports/:id/:token` turns the emailed token — which lives
 * for `privacy.export_download_ttl_hours` — into a bucket URL good for five
 * minutes, "so the object store never sees a long-lived signature". Rendering
 * is when that happens, because the link is what somebody clicks and a second
 * button would mean two chances for the short URL to expire.
 *
 * Unlike the restore and change-of-address links, redeeming on render is safe:
 * this token is not single-use, and minting a signed URL that nobody follows
 * costs nothing.
 *
 * ## Four outcomes, and three of them are not errors
 *
 * "Still being prepared" is the job not having finished, and "the window has
 * closed and the file is gone" is the retention policy working. Both are shown
 * as states rather than as failures.
 */

import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { Button } from '@jeiger/ui';

import { exportDownload } from '@/lib/server/account';
import { hasSessionCookie } from '@/lib/server/session';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('account.exports');
  return { title: t('title'), robots: { index: false, follow: false } };
}

export default async function ExportDownloadPage({
  params,
}: {
  readonly params: Promise<{ id: string; token: string }>;
}): Promise<React.JSX.Element> {
  const [{ id, token }, t, signedIn] = await Promise.all([
    params,
    getTranslations('account.exports'),
    hasSessionCookie(),
  ]);

  // The route is authenticated: the export is about one account and the token
  // alone is not a credential for it.
  if (!signedIn) {
    redirect(`/login?next=${encodeURIComponent(`/account/exports/${id}/${token}`)}`);
  }

  const grant = await exportDownload(id, token);

  return (
    <div className="flex max-w-md flex-col gap-4">
      <h1 className="type-h1">{t('title')}</h1>

      {grant.kind === 'ready' ? (
        <>
          <p className="type-body-sm text-foreground">{t('ready')}</p>
          <p className="type-caption text-foreground-subtle">
            {t('expires', { expires: formatWhen(grant.expiresAt) })}
          </p>
          <Button asChild className="self-start">
            {/*
              A plain link to the signed URL, not a fetch: the file is served by
              the object store and the browser's own download is what should
              handle it.
            */}
            <a href={grant.url} rel="noreferrer">
              {t('download')}
            </a>
          </Button>
        </>
      ) : (
        <p className="type-body-sm text-foreground-muted">{t(grant.kind)}</p>
      )}
    </div>
  );
}

function formatWhen(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}
