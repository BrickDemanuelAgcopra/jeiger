/**
 * `/groups/:slug` — About: what the group is, and how to join it (`GRP-1`,
 * `GRP-2`).
 *
 * The description is blanked by the API when a private group hides it from
 * this viewer, and `hiddenForViewer` says so; the page renders the notice in
 * that case rather than an empty paragraph. The join control's state is
 * `joinStateOf`'s — see `lib/group-view.ts`.
 */

import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { AdSlot } from '@/components/ads/ad-slot';
import { HiddenSection } from '@/components/groups/group-tabs';
import { JoinPanel } from '@/components/groups/join-panel';
import { isHidden, joinStateOf } from '@/lib/group-view';
import { csrfToken } from '@/lib/server/csrf';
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
  const questions = state === 'can_join' ? await groupQuestions(group.id) : [];

  return (
    <div className="flex flex-col gap-8">
      <section aria-labelledby="about-heading" className="flex max-w-3xl flex-col gap-3">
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
