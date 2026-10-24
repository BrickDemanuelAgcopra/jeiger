/**
 * `/groups/:slug` — the frame every group tab renders inside (`GRP-1`, `GRP-2`,
 * feature map §10).
 *
 * ## Public, and privacy-aware by asking rather than deciding
 *
 * `GET /groups/:idOrSlug` is `@Public()` and answers what *this* viewer may
 * see: a pending group is a 404 to anyone but its organizers, and a private
 * group blanks what it hides and says so in `hiddenForViewer`. This layout
 * renders that answer. It never works out privacy itself — `groupVisibilityFor`
 * runs once, in the API, and a second opinion here would be the one that
 * drifts.
 *
 * ## The member count is withheld, not zero
 *
 * `memberCount: null` means the member list is hidden from this viewer, and
 * the header says "members are private" rather than "0 members", which for a
 * private community would be a claim instead of a withholding.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { Badge } from '@jeiger/ui';

import { glassPanel } from '@/lib/glass';
import { GroupTabs } from '@/components/groups/group-tabs';
import { loadGroupPage } from '@/lib/server/groups';
import { cachedImage, cachedImages, drawableUnasked, drawableUnaskedAll } from '@/lib/server/media';

export async function generateMetadata({
  params,
}: {
  readonly params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const page = await loadGroupPage(slug);
  if (page === null) return { robots: { index: false, follow: false } };

  const { group } = page;
  return {
    title: group.name,
    // Only an approved public group belongs in a search engine — the same rule
    // that decides whether it is in `group_index`.
    robots:
      group.status === 'approved' && group.visibility === 'public'
        ? { index: true, follow: true }
        : { index: false, follow: false },
  };
}

export default async function GroupLayout({
  children,
  params,
}: {
  readonly children: React.ReactNode;
  readonly params: Promise<{ slug: string }>;
}): Promise<React.JSX.Element> {
  const [{ slug }, t] = await Promise.all([params, getTranslations('groups')]);

  const page = await loadGroupPage(slug);
  if (page === null) notFound();
  const { group } = page;

  /*
   * §25 rows 4 and 5 (P82b). Both are on the read and both are already
   * decided: the API sends `logoMediaId` and `websiteUrl` only while the
   * primary organizer's plan carries `branding`, and `sponsors` only while it
   * carries `sponsors` — resolved on the *organizer's* plan rather than the
   * reader's, because somebody looking at a group page bought nothing. So
   * there is nothing here to decide; the fields are present or they are not.
   */
  const [logo, sponsorLogos] = await Promise.all([
    // A logo is drawn beside a name with no room for anything else (q633).
    group.logoMediaId === null ? undefined : cachedImage(group.logoMediaId).then(drawableUnasked),
    // Sponsor logos, same as the group's own (q633).
    cachedImages(group.sponsors.map((sponsor) => sponsor.logoMediaId)).then(drawableUnaskedAll),
  ]);

  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Badge size="sm" tone="neutral">
            {t(`visibility.${group.visibility}`)}
          </Badge>
          {group.status === 'approved' ? null : (
            <Badge size="sm" tone="warning">
              {t(`status.${group.status}`)}
            </Badge>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {/*
            An `alt` of the group's name rather than `alt=""`: the logo *is*
            the name for somebody who recognises it. Not `next/image`, for the
            reason the listing header gives — an unallow-listed CDN host should
            show no logo rather than fail the render.
          */}
          {logo === undefined ? null : (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={logo.url}
              srcSet={logo.srcSet}
              sizes="56px"
              alt={group.name}
              width={logo.width}
              height={logo.height}
              decoding="async"
              className="size-14 shrink-0 rounded-lg border border-border object-contain"
            />
          )}
          <h1 className="type-h1">{group.name}</h1>
        </div>

        {group.websiteUrl === null ? null : (
          <p className="type-body-sm">
            {/*
              `nofollow ugc noopener noreferrer`, the same treatment a listing's
              website gets: an organizer typed this, `sponsor.url_policy` is the
              only thing that vetted it, and it must not pass link equity or a
              referrer.
            */}
            <a
              href={group.websiteUrl}
              target="_blank"
              rel="nofollow ugc noopener noreferrer"
              className="underline underline-offset-4"
            >
              {group.websiteUrl}
            </a>
          </p>
        )}
        <p className="type-body-sm text-foreground-muted">
          {group.memberCount === null
            ? t('membersPrivate')
            : t('memberCount', { count: group.memberCount })}
          {' · '}
          {t(`policy.${group.membershipPolicy}`)}
        </p>
      </header>

      <GroupTabs
        slug={group.slug}
        navLabel={t('tabs.label')}
        labels={{
          about: t('tabs.about'),
          events: t('tabs.events'),
          members: t('tabs.members'),
          discussions: t('tabs.discussions'),
        }}
      />

      {children}

      {group.sponsors.length === 0 ? null : (
        <section
          aria-labelledby="sponsors-heading"
          className={glassPanel('flex flex-col gap-3 p-5 sm:p-6')}
        >
          <h2 id="sponsors-heading" className="type-h3">
            {t('sponsors')}
          </h2>
          {/*
            Approved sponsors in the organizer's order, and nothing about the
            review: `PublicSponsorResponse` carries neither the status nor the
            administrator's note, so a page cannot publish a decision to the
            readers it was made to protect.
          */}
          <ul className="flex flex-wrap items-center gap-4">
            {group.sponsors.map((sponsor) => {
              const image = sponsorLogos.get(sponsor.logoMediaId);
              const logoImage =
                image === undefined ? (
                  <span className="text-sm">{sponsor.name}</span>
                ) : (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={image.url}
                    srcSet={image.srcSet}
                    sizes="112px"
                    alt={sponsor.name}
                    width={image.width}
                    height={image.height}
                    loading="lazy"
                    decoding="async"
                    className="h-12 w-28 object-contain"
                  />
                );

              return (
                <li key={sponsor.id}>
                  {sponsor.url === null ? (
                    logoImage
                  ) : (
                    <a
                      href={sponsor.url}
                      target="_blank"
                      rel="nofollow sponsored noopener noreferrer"
                      className="block rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      {logoImage}
                    </a>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}
