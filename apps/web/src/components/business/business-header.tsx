/**
 * The listing header — feature map §9's "Detail header: name, rating, count,
 * category, price, claimed/license badges, photos, logo (upgrade), open/closed,
 * address, phone, website".
 *
 * A server component: every field is on the listing the page already fetched,
 * and none of it changes without a navigation.
 *
 * ## Open/closed is the API's answer, formatted here
 *
 * `GET /businesses/:idOrSlug` resolves `openState` against the regular hours,
 * the special dates, an adopted holiday template and the approved closures.
 * This renders it. The only computation is the *time*, which is formatted in
 * the **listing's** zone — a bar in Tokyo closes at 23:00 Tokyo time whoever is
 * reading, and rendering that instant in the viewer's zone would print a
 * confidently wrong number.
 *
 * ## The logo is an upgrade, and the initial is the fallback
 *
 * Feature map §9 puts "logo (upgrade)" under a subscription. P82 filled the
 * slot: `BusinessResponse.logoMediaId` is present **only while the owner holds
 * `can('branding')`**, resolved on the owner's plan rather than on the
 * reader's, so a lapsed plan renders the initial again and the column keeps the
 * logo for when the plan comes back (ADR-090 §2). Nothing here asks about a
 * plan — the field is either there or it is not, which is the whole point of
 * the API answering the question.
 */

import { RatingStars, Badge, Icon, cn } from '@jeiger/ui';
import { getTranslations } from 'next-intl/server';
import { BUSINESS_BADGES, type BusinessBadge, type OpenStateName } from '@jeiger/contracts';

import { analyticsLinkProps } from '@/lib/analytics-links';
import type { ApiBusiness } from '@/lib/server/business';
import { formatAddress } from '@/lib/server/business';
import type { ResolvedImage } from '@/lib/server/media';

export interface BusinessHeaderProps {
  readonly business: ApiBusiness;
  /** From `GET /reviews/business/:id/summary`. `null` below the display threshold. */
  readonly rating: number | null;
  readonly reviewCount: number;
  /** Category names, already resolved from the taxonomy. */
  readonly categoryNames: readonly string[];
  /** "Closes 23:00", already formatted in the listing's zone. */
  readonly openLabel?: string | undefined;
  /** The listing's first photo, with its whole variant ladder. */
  readonly cover?: ResolvedImage | undefined;
  /** §25's logo upgrade, resolved — absent when the owner's plan does not carry it. */
  readonly logo?: ResolvedImage | undefined;
}

export async function BusinessHeader({
  business,
  rating,
  reviewCount,
  categoryNames,
  openLabel,
  cover,
  logo,
}: BusinessHeaderProps): Promise<React.JSX.Element> {
  const t = await getTranslations('business');
  const address = formatAddress(business.address);

  return (
    <header className="flex flex-col gap-4">
      {cover === undefined ? null : (
        // Not `next/image`: the media CDN origin is configured through
        // `remotePatterns`, and a listing whose photo lives on a host an
        // operator has not allow-listed should show no photo rather than fail
        // the whole render. `fetchPriority="high"` because this is the LCP
        // element on the page.
        <img
          src={cover.url}
          srcSet={cover.srcSet}
          // Full width of the content column, which is capped at the app's
          // `max-w-6xl`.
          sizes="(min-width: 1152px) 1152px, 100vw"
          alt=""
          width={cover.width}
          height={cover.height}
          // The LCP element on this page, so it is neither lazy nor deferred.
          fetchPriority="high"
          decoding="async"
          className="h-56 w-full rounded-lg object-cover"
        />
      )}

      <div className="flex flex-wrap items-start gap-4">
        {/*
          The logo slot. An `alt` of the business's name rather than `alt=""`:
          the logo *is* the name for a reader who recognises it, and the `<h1>`
          beside it means a screen reader would otherwise hear nothing here.
          The initial fallback stays `aria-hidden`, because "J" is decoration.
        */}
        {logo === undefined ? (
          <span
            aria-hidden="true"
            className="grid size-16 shrink-0 place-items-center rounded-lg border border-border bg-surface-muted type-h3"
          >
            {business.name.slice(0, 1).toLocaleUpperCase()}
          </span>
        ) : (
          // eslint-disable-next-line @next/next/no-img-element -- see the cover above.
          <img
            src={logo.url}
            srcSet={logo.srcSet}
            sizes="64px"
            alt={business.name}
            width={logo.width}
            height={logo.height}
            decoding="async"
            className="size-16 shrink-0 rounded-lg border border-border object-contain"
          />
        )}

        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="type-h1">{business.name}</h1>
            {/*
              Only the badges `computeBusinessBadges` can actually produce.
              `BUSINESS_BADGES` is a closed list in `@jeiger/contracts`, so a
              badge added there without a translation is a **compile** error
              here rather than a raw `verified_license` shown to a reader.
            */}
            {business.badges.filter(isBadge).flatMap((badge) =>
              /*
                TASK-106o · q1101: `certified` reads as each program's own
                label ("Certified Plumber"), which is what the program
                certified; the generic word is left for a response without
                the programs.
              */
              badge === 'certified' && business.certifiedPrograms.length > 0 ? (
                business.certifiedPrograms.map((program) => (
                  <Badge key={`certified:${program.programId}`} tone="solid" mono size="sm">
                    {program.badgeLabel}
                  </Badge>
                ))
              ) : (
                <Badge key={badge} tone="solid" mono size="sm">
                  {t(BADGE_KEYS[badge])}
                </Badge>
              ),
            )}
          </div>

          <p className="text-sm text-foreground-muted">
            {[
              categoryNames.join(' · '),
              business.priceLevel === null ? null : '$'.repeat(business.priceLevel),
              business.yearsInBusiness === null
                ? null
                : t('yearsInBusiness', { years: business.yearsInBusiness }),
            ]
              .filter((part): part is string => part !== null && part.length > 0)
              .join(' · ')}
          </p>

          <div className="flex flex-wrap items-center gap-3">
            <RatingStars
              value={rating}
              count={reviewCount}
              emptyLabel={t('noRatingYet')}
              label={String(t.raw('ratingLabel'))}
            />
            {business.openState === null ? null : (
              <OpenState
                state={business.openState.state}
                label={openLabel}
                openWord={t('open')}
                closedWord={t('closed')}
                temporarilyWord={t('closedTemporarily')}
                permanentlyWord={t('closedPermanently')}
              />
            )}
          </div>

          <dl className="flex flex-col gap-1 text-sm text-foreground-muted">
            {address === undefined ? null : (
              <div className="flex items-center gap-2">
                <dt className="sr-only">{t('address')}</dt>
                <Icon name="map-pin" className="size-4" />
                <dd>{address}</dd>
              </div>
            )}
            {business.phone === null ? null : (
              <div className="flex items-center gap-2">
                <dt className="sr-only">{t('phone')}</dt>
                <Icon name="phone" className="size-4" />
                {/* A real `tel:` link, so the number is one tap on a phone and
                    copyable everywhere else. */}
                <dd>
                  <a
                    href={`tel:${business.phone}`}
                    className="underline underline-offset-4"
                    {...analyticsLinkProps('business.call_click', business.id)}
                  >
                    {business.phone}
                  </a>
                </dd>
              </div>
            )}
            {business.website === null ? null : (
              <div className="flex items-center gap-2">
                <dt className="sr-only">{t('website')}</dt>
                <Icon name="globe" className="size-4" />
                <dd className="truncate">
                  {/*
                    `rel="nofollow ugc noopener noreferrer"` on an outbound link
                    from a directory listing: `ugc` and `nofollow` because the
                    URL is content a business supplied and a directory must not
                    pass ranking to it on demand, and `noopener noreferrer`
                    because a `_blank` target without them hands the destination
                    a handle on this page.
                  */}
                  <a
                    href={business.website}
                    target="_blank"
                    rel="nofollow ugc noopener noreferrer"
                    // q987 · hands a sponsored click's unit id on (`AdHandoff`).
                    data-ad-handoff={business.id}
                    className="underline underline-offset-4"
                    {...analyticsLinkProps('business.website_click', business.id)}
                  >
                    {displayHost(business.website)}
                  </a>
                </dd>
              </div>
            )}
          </dl>
        </div>
      </div>

      {business.highlights.length === 0 ? null : (
        <ul className="flex flex-wrap gap-2">
          {business.highlights.map((highlight) => (
            <li key={highlight}>
              <Badge tone="glass" size="sm">
                {highlight.replaceAll('_', ' ')}
              </Badge>
            </li>
          ))}
        </ul>
      )}
    </header>
  );
}

function OpenState({
  state,
  label,
  openWord,
  closedWord,
  temporarilyWord,
  permanentlyWord,
}: {
  readonly state: OpenStateName;
  readonly label: string | undefined;
  readonly openWord: string;
  readonly closedWord: string;
  readonly temporarilyWord: string;
  readonly permanentlyWord: string;
}): React.JSX.Element {
  const word =
    state === 'open'
      ? openWord
      : state === 'closed_permanently'
        ? permanentlyWord
        : state === 'closed_temporarily'
          ? temporarilyWord
          : closedWord;

  return (
    // Never colour alone (WCAG 1.4.1): the word is always present, and the
    // permanent case says so rather than reading as an ordinary "Closed".
    <span
      data-state={state}
      className={cn(
        'flex items-center gap-1 text-sm',
        state === 'open' ? 'text-success' : 'text-foreground-muted',
      )}
    >
      <Icon name="clock" className="size-4" />
      {word}
      {label === undefined ? null : <span className="text-foreground-subtle">{label}</span>}
    </span>
  );
}

/**
 * Each badge's message key, total over `BUSINESS_BADGES`.
 *
 * `satisfies` is what makes it total: adding a badge to the contract without a
 * key stops the build, which is the failure this is for.
 */
const BADGE_KEYS = {
  hot_and_new: 'badge.hotAndNew',
  claimed: 'badge.claimed',
  verified: 'badge.verified',
  verified_license: 'badge.verifiedLicense',
  response_quality: 'badge.responseQuality',
  certified: 'badge.certified',
} as const satisfies Record<BusinessBadge, string>;

function isBadge(value: string): value is BusinessBadge {
  return (BUSINESS_BADGES as readonly string[]).includes(value);
}

/** The host, which is what a reader recognises. The full URL is the `href`. */
function displayHost(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./u, '');
  } catch {
    return url;
  }
}
