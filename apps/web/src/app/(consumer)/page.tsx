/**
 * `/` — the home feed's shell (`HOME-1`, feature map §6).
 *
 * **The masonry feed itself is P29's.** What P28 ships is the shape it renders
 * into: a public page that a signed-out visitor can reach, reading its data
 * through the `"use cache"` layer, with a gated control demonstrating the
 * `can()` path end to end.
 *
 * ## It is the landing page for signed-out visitors
 *
 * That is why `/` is public in `lib/routes.ts` and why `/flags/evaluate` is
 * `@Public()` on the API — the flag endpoint's own header gives this page as
 * the reason it exists. A visitor with no session sees the feed and a prompt to
 * create an account; they do not see a redirect.
 *
 * ## The `Gate` here is a real demonstration, not a placeholder
 *
 * `event.create.date` is the key PRD §5.3 uses as its example of the rule
 * ("Clients ask `can(user, 'event.create.date')`, never
 * `if (plan === 'premium')`"). The decision is resolved *server-side* and
 * passed in, so the control renders correctly on first paint with no request —
 * which is the pattern P29 and P30 should copy.
 */

import { getTranslations } from 'next-intl/server';
import Link from 'next/link';
import { Button } from '@jeiger/ui';

import { Gate } from '@/components/can/gate';
import { can } from '@/lib/server/can';
import { cachedPublicFlags } from '@/lib/server/cached';
import { hasSessionCookie } from '@/lib/server/session';

export default async function HomePage(): Promise<React.JSX.Element> {
  const [t, signedIn, flags] = await Promise.all([
    getTranslations('home'),
    hasSessionCookie(),
    // Cached for `minutes` and anonymous by construction — a `"use cache"`
    // scope cannot read a cookie, which is what keeps it shareable.
    cachedPublicFlags(),
  ]);

  // Resolved server-side so the gated control is correct on first paint. An
  // anonymous visitor resolves to denied, and the control simply is not drawn.
  const createDateEvent = signedIn ? await can('event.create.date') : undefined;

  return (
    <div className="flex flex-col gap-8">
      <section className="flex flex-col gap-3">
        <h1 className="text-heading-lg">{t('title')}</h1>
        <p className="text-foreground-muted">{t('subtitle')}</p>

        {signedIn ? (
          <Gate
            feature="event.create.date"
            initial={createDateEvent}
            upgrade={
              <Button asChild variant="secondary">
                <Link href="/settings">Upgrade to create Date Events</Link>
              </Button>
            }
          >
            <Button asChild>
              <Link href="/events/new">Create a Date Event</Link>
            </Button>
          </Gate>
        ) : (
          <div className="flex flex-col gap-2">
            <p className="text-sm text-foreground-muted">{t('signedOutCta')}</p>
            <Button asChild className="self-start">
              <Link href="/register">{(await getTranslations('nav'))('register')}</Link>
            </Button>
          </div>
        )}
      </section>

      <section
        aria-labelledby="feed-heading"
        className="rounded-lg border border-dashed border-border p-8 text-center"
      >
        <h2 id="feed-heading" className="text-heading-sm">
          {t('feedComingSoon')}
        </h2>
        <p className="text-sm text-foreground-muted">{t('feedComingSoonDetail')}</p>
        {/* Proves the cached anonymous read reached the render. P29 replaces
            this block with the masonry grid. */}
        <p className="sr-only" data-testid="flag-count">
          {Object.keys(flags).length} flags resolved
        </p>
      </section>
    </div>
  );
}
