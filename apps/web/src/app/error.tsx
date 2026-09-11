'use client';

/**
 * The route-level error boundary.
 *
 * Next requires this to be a Client Component: it catches errors thrown while
 * rendering the tree below it, which is a client-side concern even when the
 * error originated on the server.
 *
 * ## The message is never shown
 *
 * In production React strips the message from a server-thrown error before it
 * reaches the browser and replaces it with a digest — deliberately, because an
 * error message can carry a query, a file path or an internal hostname. This
 * component shows the digest instead, which is the correlation handle that lets
 * somebody find the real error in the logs (PDD §17) without it being published.
 *
 * Rendering `error.message` here would defeat that in development *and* teach
 * the habit of showing it, so it is not rendered at all.
 */

import { useEffect } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@jeiger/ui';

export default function RouteError({
  error,
  reset,
}: {
  readonly error: Error & { digest?: string };
  readonly reset: () => void;
}): React.JSX.Element {
  const t = useTranslations('errors');

  useEffect(() => {
    // The server already logged it; this is the browser-side half, so a
    // client-only failure is not invisible.
    // eslint-disable-next-line no-console -- the app's only client log.
    console.error('[render] route error', error.digest ?? 'no-digest');
  }, [error]);

  return (
    <div role="alert" className="flex flex-col items-start gap-4 py-12">
      <h1 className="text-heading-md">{t('pageTitle')}</h1>
      <p className="text-foreground-muted">{t('pageBody')}</p>
      {error.digest === undefined ? null : (
        <p className="font-mono text-xs text-foreground-subtle">{error.digest}</p>
      )}
      <Button onClick={reset}>{t('retry')}</Button>
    </div>
  );
}
