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
 * shows the digest instead, which is the correlation handle that lets somebody
 * find the real error in the logs (PDD §17) without it being published.
 *
 * Rendering `error.message` here would defeat that in development *and* teach
 * the habit of showing it, so it is not rendered at all.
 *
 * ## Most of this dashboard does not reach here
 *
 * `lib/server/read.ts` turns a refused or unreachable panel into a message on
 * the page rather than a throw, because a Billing Only member being shown an
 * error boundary for a section they were never allowed to see would be a
 * support ticket about the wrong thing. This boundary is for a genuine fault.
 */

import { useEffect } from 'react';
import { Button } from '@jeiger/ui';

export default function RouteError({
  error,
  reset,
}: {
  readonly error: Error & { digest?: string };
  readonly reset: () => void;
}): React.JSX.Element {
  useEffect(() => {
    // The server already logged it; this is the browser-side half, so a
    // client-only failure is not invisible.
    // eslint-disable-next-line no-console -- the app's only client log.
    console.error('[render] route error', error.digest ?? 'no-digest');
  }, [error]);

  return (
    <div role="alert" className="flex flex-col items-start gap-4 py-12">
      <h1 className="type-h2">This screen could not be shown</h1>
      <p className="text-foreground-muted">
        Something failed while rendering it. Nothing was changed by loading this page.
      </p>
      {error.digest === undefined ? null : (
        <p className="font-mono text-xs text-foreground-subtle">{error.digest}</p>
      )}
      <Button onClick={reset}>Try again</Button>
    </div>
  );
}
