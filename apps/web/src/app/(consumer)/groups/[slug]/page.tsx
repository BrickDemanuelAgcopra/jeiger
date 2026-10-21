/**
 * `/groups/:slug` — About: what the group is, and how to join it (`GRP-1`,
 * `GRP-2`).
 *
 * The description is blanked by the API when a private group hides it from
 * this viewer, and `hiddenForViewer` says so; the page renders the notice in
 * that case rather than an empty paragraph. The join control's state is
 * `joinStateOf`'s — see `lib/group-view.ts`. Membership dues (`RSVP-5`,
 * TASK-103c) sit under it: what membership costs here, and the member's own
 * dues.
 */

import { notFound } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { cardVariants, cn } from '@jeiger/ui';

import { AdSlot } from '@/components/ads/ad-slot';
import { HiddenSection } from '@/components/groups/group-tabs';
import { DuesPanel } from '@/components/groups/dues-panel';
import { JoinPanel } from '@/components/groups/join-panel';
import { isHidden, joinStateOf } from '@/lib/group-view';
import { csrfToken } from '@/lib/server/csrf';
import { stripePublishableKey } from '@/lib/server/env';
import { groupDues, isRefused as duesRefused } from '@/lib/server/giving';
import { groupQuestions, loadGroupPage } from '@/lib/server/groups';
import { hasSessionCookie } from '@/lib/server/session';

export default async function GroupAboutPage({
  params,
}: {
  readonly params: Promise<{ slug: string }>;
}): Promise<React.JSX.Element> {
  const [{ slug }, t, signedIn, csrf] = await Promise.all([
    params,
    getTranslations('groups'),
    hasSessionCookie(),
    csrfToken(),
  ]);

  const page = await loadGroupPage(slug);
  if (page === null) notFound();
  const { group, viewer } = page;

  const state = joinStateOf(group, viewer, signedIn);
  /*
   * TASK-103c · `RSVP-5` — dues. The read is the caller's own dues, so it is
   * asked only with a session; a refusal (`member_dues` off here) draws no
   * panel rather than a broken one, because the group page is not about dues.
   */
  const [questions, dues, locale] = await Promise.all([
    state === 'can_join' ? groupQuestions(group.id) : Promise.resolve([]),
    signedIn ? groupDues(group.id) : Promise.resolve(null),
    getLocale(),
  ]);

  return (
    <div className="flex flex-col gap-8">
      {/* TASK-117s PR-3: the About text on the kit's floating glass card. */}
      <section
        aria-labelledby="about-heading"
        className={cn(cardVariants({ variant: 'glass' }), 'flex max-w-3xl flex-col gap-3 p-6')}
      >
        <h2 id="about-heading" className="type-h3">
          {t('about.heading')}
        </h2>
        {isHidden(group, 'descriptions') ? (
          <HiddenSection>{t('hidden.descriptions')}</HiddenSection>
        ) : group.description === null || group.description.length === 0 ? (
          <p className="text-sm text-foreground-muted">{t('about.noDescription')}</p>
        ) : (
          // Plain text through React, which escapes it. Organizer copy is never
          // rendered as HTML.
          <p className="type-body whitespace-pre-line text-foreground">{group.description}</p>
        )}

        {group.socialLinks.length === 0 ? null : (
          <ul aria-label={t('about.links')} className="flex flex-wrap gap-3 text-sm">
            {group.socialLinks.map((link) => (
              <li key={link.url}>
                <a
                  href={link.url}
                  rel="noopener noreferrer nofollow ugc"
                  target="_blank"
                  className="text-link underline underline-offset-4"
                >
                  {link.label}
                </a>
              </li>
            ))}
          </ul>
        )}
      </section>

      <JoinPanel
        csrf={csrf}
        groupId={group.id}
        slug={group.slug}
        state={state}
        policy={group.membershipPolicy}
        photoRequired={group.photoRequired}
        questions={questions}
        returnTo={`/groups/${group.slug}`}
      />

      {dues === null || duesRefused(dues) ? null : (
        <DuesPanel
          csrf={csrf}
          groupId={group.id}
          slug={group.slug}
          view={dues}
          locale={locale}
          publishableKey={stripePublishableKey()}
        />
      )}

      {/* TASK-094a · `ADS-1`'s group-page placement; never this group itself. */}
      <AdSlot
        placement="group_page"
        pageSubjectId={group.id}
        categoryId={group.categoryId ?? undefined}
        locationId={group.locationId ?? undefined}
      />
    </div>
  );
}
