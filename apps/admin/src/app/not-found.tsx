/**
 * The 404 page.
 *
 * A Server Component, unlike `error.tsx`: `notFound()` is a render-time
 * decision rather than a thrown fault, so there is nothing to catch and no
 * state to reset.
 *
 * ## What reaches it
 *
 * `(admin)/[...section]/page.tsx` calls `notFound()` for a path
 * `src/lib/nav.ts` does not know. That is the point of the catch-all being
 * catalogue-driven: an unbuilt §40 section renders a page naming the task that
 * will build it, and a URL that is simply not part of the console renders this.
 * A catch-all that answered "planned in TASK-???" for anything would make a
 * genuinely missing route impossible to spot.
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
        This path is not part of the Super Admin navigation. If you expected a section here, check
        the sidebar — every section feature map §40 lists is in it, including the ones a later task
        builds.
      </p>
      <Button asChild>
        <Link href="/">Back to the dashboard</Link>
      </Button>
    </div>
  );
}
