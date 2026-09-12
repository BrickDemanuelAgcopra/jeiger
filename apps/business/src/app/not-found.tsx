/**
 * The 404 page.
 *
 * A Server Component, unlike `error.tsx`: `notFound()` is a render-time
 * decision rather than a thrown fault, so there is nothing to catch and no
 * state to reset.
 *
 * ## What reaches it
 *
 * Three things. A `businessId` the caller holds no grant at — which is 404
 * rather than 403 deliberately, because "you do not have permission for this
 * business" would confirm that the id names a real listing. A product id that
 * is not this listing's, for the same reason. And a path
 * `b/[businessId]/[...planned]` does not recognise: an unbuilt section renders
 * the task that will build it, and a URL that is simply not part of the
 * dashboard renders this. A catch-all that answered "planned in TASK-???" for
 * anything would make a genuinely missing route impossible to spot.
 *
 * ## `connection()` opts it out of prerendering, and it has to
 *
 * Under `cacheComponents` Next tries to prerender `/_not-found` at build time,
 * where there is no request. Awaiting `connection()` is the documented way to
 * say "this page waits for a request", which every page in this app does anyway
 * because the root layout reads the CSP nonce.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { connection } from 'next/server';
import { Button } from '@jeiger/ui';

export const metadata: Metadata = {
  title: 'Not found',
  robots: { index: false, follow: false },
};

export default async function NotFound(): Promise<React.JSX.Element> {
  await connection();

  return (
    <div className="mx-auto flex max-w-3xl flex-col items-start gap-4 px-4 py-16">
      <h1 className="type-h2">No such screen</h1>
      <p className="text-foreground-muted">
        Either this path is not part of the dashboard, or it names a business you do not work at.
        If you expected a section here, check the sidebar — every section is in it, including the
        ones a later release builds.
      </p>
      <Button asChild>
        <Link href="/">Back to your businesses</Link>
      </Button>
    </div>
  );
}
