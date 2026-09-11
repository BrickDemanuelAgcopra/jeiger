/**
 * `/events/new` — where `HOME-4` and `BIZ-5`'s "Create Event here" land.
 *
 * ## This is a placeholder, and it is a deliberate one
 *
 * PDD §7 step 5 ends at *"client navigates to the event form"*, and the event
 * form is `EVT-2`'s, built by P52. What P29 owns is everything up to it: the
 * card menu, the entitlement gate, `POST /events/drafts`, and the navigation.
 *
 * So this page renders what the draft actually contains — the theme, the
 * candidate venue, the currency — and says the form is not built yet. That is
 * worth more than a 404: it proves the draft was created and it shows the
 * person that their product carried through, which is the part of `HOME-4` that
 * can be verified today.
 *
 * ## Two ways in, and they carry different parameters
 *
 * | Parameter | Set by | Means |
 * | --- | --- | --- |
 * | `draft` | a masonry card | the id `POST /events/drafts` returned |
 * | `venue` | a listing's Create Event here | the business to preselect |
 *
 * The second creates no draft, because `POST /events/drafts` builds one from a
 * **product** and "Create Event here" starts from a venue. P52's form reads the
 * parameter; inventing a venue-only draft endpoint here would be inventing a
 * requirement.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { Button } from '@jeiger/ui';
import type { EventDraft } from '@jeiger/contracts';

import { apiFetch } from '@/lib/server/api-client';
import { business } from '@/lib/server/business';
import { accessToken, hasSessionCookie } from '@/lib/server/session';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('events.new');
  return { title: t('heading'), robots: { index: false, follow: false } };
}

export default async function NewEventPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [query, t, signedIn] = await Promise.all([
    searchParams,
    getTranslations('events.new'),
    hasSessionCookie(),
  ]);

  if (!signedIn) redirect(`/login?next=${encodeURIComponent('/events/new')}`);

  const draftId = first(query['draft']);
  const venueId = first(query['venue']);

  const [draft, venue] = await Promise.all([
    draftId === undefined ? undefined : loadDraft(draftId),
    venueId === undefined ? undefined : business(venueId),
  ]);

  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-heading-lg">{t('heading')}</h1>

      <section className="flex flex-col gap-2 rounded-lg border border-dashed border-border p-6">
        <h2 className="text-heading-sm">{t('comingSoon')}</h2>
        <p className="text-sm text-foreground-muted">{t('comingSoonDetail')}</p>
      </section>

      {draft === undefined ? null : (
        <section aria-labelledby="draft-heading" className="flex flex-col gap-2">
          <h2 id="draft-heading" className="text-heading-sm">
            {t('draftHeading')}
          </h2>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            <dt className="text-foreground-muted">{t('draftType')}</dt>
            <dd data-testid="draft-type">{t(`type.${draft.type}`)}</dd>

            <dt className="text-foreground-muted">{t('draftTheme')}</dt>
            <dd data-testid="draft-theme">{draft.themeProductIds.join(', ')}</dd>

            <dt className="text-foreground-muted">{t('draftCurrency')}</dt>
            <dd>{draft.currency}</dd>

            {draft.venueBusinessId === null ? null : (
              <>
                <dt className="text-foreground-muted">{t('draftVenue')}</dt>
                <dd data-testid="draft-venue">{draft.venueBusinessId}</dd>
              </>
            )}
          </dl>
        </section>
      )}

      {venue === undefined || venue === null ? null : (
        <section aria-labelledby="venue-heading" className="flex flex-col gap-2">
          <h2 id="venue-heading" className="text-heading-sm">
            {t('venueHeading')}
          </h2>
          <p className="text-sm" data-testid="preselected-venue">
            <Link href={`/biz/${venue.slug}`} className="underline underline-offset-4">
              {venue.name}
            </Link>
          </p>
        </section>
      )}

      <Button asChild variant="secondary" className="self-start">
        <Link href="/">{t('backToFeed')}</Link>
      </Button>
    </div>
  );
}

/**
 * One of this account's drafts.
 *
 * `GET /events/drafts/:id` answers 404 for anybody else's, so a guessed id is
 * simply an absent panel rather than a leak — and rendering the page without it
 * is better than a 404, because the person got here from a control that worked.
 */
async function loadDraft(draftId: string): Promise<EventDraft | undefined> {
  const token = await accessToken();
  if (token === undefined) return undefined;

  try {
    return await apiFetch<EventDraft>({ path: `/events/drafts/${draftId}`, accessToken: token });
  } catch {
    return undefined;
  }
}

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}
