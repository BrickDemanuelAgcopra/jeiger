/**
 * `/biz/:slug/menu` — the restaurant's menus and its Order panel (`RST-3`,
 * feature map §22 row 5 "Consumer": menu, popular dishes, dish photos, dietary
 * attributes, order online; P98c · TASK-098c over P98a's public reads).
 *
 * ## Order first
 *
 * The listing's Order button lands here (`#order`): a restaurant may offer
 * delivery, takeout and catering through different providers, so the guest
 * chooses one before JEIGER records the referral. The panel sits above the
 * menu because it is what the button promised.
 *
 * ## A price is the menu's, in the menu's currency
 *
 * Every price is integer minor units of the currency the menu was created in,
 * formatted in the reader's locale — never converted, because the restaurant
 * charges what it printed. A dish with no price ("market price") says so
 * rather than drawing a zero.
 *
 * ## What a guest never reads
 *
 * A dietary mark the catalogue has retired (`dietaryLabelsFor` drops it — the
 * platform no longer stands behind it, q885), a dish photograph moderation has
 * not approved (the API sends only approved ones), and one the Private
 * Detector covered — a dish card has no room for a "View anyway" control, so it
 * draws no photograph, as a listing card does (P85a).
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { Badge, formatMoney } from '@jeiger/ui';
import { dietaryLabelsFor, type PublicMenu, type DietaryMark } from '@jeiger/contracts';

import { OrderOptions } from '@/components/business/order-options';
import { dietaryMarks } from '@/lib/server/business';
import { loadBusinessPage } from '@/lib/server/business-page';
import { csrfToken } from '@/lib/server/csrf';
import { drawableUnasked, toResolvedImage } from '@/lib/server/media';
import { orderingOptions, publicMenus } from '@/lib/server/restaurant';
import { glassPanel } from '@/lib/glass';

export async function generateMetadata({
  params,
}: {
  readonly params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const [data, t] = await Promise.all([loadBusinessPage(slug), getTranslations('business')]);

  return { title: `${t('tabs.menu')} · ${data.business.name}` };
}

export default async function BusinessMenuPage({
  params,
}: {
  readonly params: Promise<{ slug: string }>;
}): Promise<React.JSX.Element> {
  const { slug } = await params;
  const data = await loadBusinessPage(slug);
  // A listing with neither is not offered the tab; a typed URL is not found.
  if (!data.hasMenu) notFound();

  const [menus, options, marks, csrf, locale, t] = await Promise.all([
    publicMenus(data.business.id),
    orderingOptions(data.business.id),
    dietaryMarks(),
    csrfToken(),
    getLocale(),
    getTranslations('business.menu'),
  ]);

  return (
    <div className="flex flex-col gap-8">
      {options.length === 0 ? null : (
        <section
          id="order"
          aria-labelledby="order-heading"
          className={glassPanel('flex flex-col gap-3 p-5 sm:p-6')}
        >
          <h2 id="order-heading" className="text-lg font-semibold">
            {t('orderHeading')}
          </h2>
          <OrderOptions csrf={csrf} businessId={data.business.id} options={options} />
        </section>
      )}

      {menus.length === 0 ? (
        <p className={glassPanel('text-sm text-foreground-muted p-4')}>{t('none')}</p>
      ) : (
        menus.map((menu) => (
          <MenuSection
            key={menu.id}
            menu={menu}
            marks={marks}
            locale={locale}
            copy={{
              emptySection: t('emptySection'),
              noPrice: t('noPrice'),
              marks: t('marks'),
              popular: t('popular'),
              unavailable: t('unavailable'),
            }}
          />
        ))
      )}
    </div>
  );
}

interface MenuCopy {
  readonly emptySection: string;
  readonly noPrice: string;
  readonly marks: string;
  readonly popular: string;
  readonly unavailable: string;
}

function MenuSection({
  menu,
  marks,
  locale,
  copy,
}: {
  readonly menu: PublicMenu;
  readonly marks: readonly DietaryMark[];
  readonly locale: string;
  readonly copy: MenuCopy;
}): React.JSX.Element {
  return (
    <section aria-labelledby={`menu-${menu.id}`} className="flex flex-col gap-4">
      <header className="flex flex-col gap-1">
        <h2 id={`menu-${menu.id}`} className="text-xl font-semibold">
          {menu.name}
        </h2>
        {menu.description === null ? null : (
          <p className="text-sm text-foreground-muted">{menu.description}</p>
        )}
      </header>

      {menu.sections.map((section) => (
        <section
          key={section.id}
          aria-labelledby={`section-${section.id}`}
          className={glassPanel('flex flex-col gap-2 p-5')}
        >
          <h3 id={`section-${section.id}`} className="text-base font-semibold">
            {section.name}
          </h3>
          {section.description === null ? null : (
            <p className="text-sm text-foreground-muted">{section.description}</p>
          )}
          {section.items.length === 0 ? (
            <p className="text-sm text-foreground-subtle">{copy.emptySection}</p>
          ) : (
            <ul className="flex flex-col divide-y divide-border">
              {section.items.map((dish) => {
                const labels = dietaryLabelsFor(dish, marks);
                const photo = drawableUnasked(
                  dish.photos[0] === undefined ? undefined : toResolvedImage(dish.photos[0]),
                );
                return (
                  <li
                    key={dish.id}
                    className="flex gap-3 py-3"
                    data-testid={`dish-${dish.id}`}
                    aria-label={dish.name}
                  >
                    {photo === undefined ? null : (
                      // Not `next/image`, for the reason the listing's cover gives.
                      // eslint-disable-next-line @next/next/no-img-element -- see above.
                      <img
                        src={photo.url}
                        srcSet={photo.srcSet}
                        sizes="96px"
                        alt=""
                        width={photo.width}
                        height={photo.height}
                        loading="lazy"
                        decoding="async"
                        className="size-24 shrink-0 rounded-md object-cover"
                      />
                    )}
                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                        <span className="font-medium">{dish.name}</span>
                        <span className="text-sm tabular-nums">
                          {dish.priceMinor === null
                            ? copy.noPrice
                            : formatMoney(dish.priceMinor, menu.currency, locale)}
                        </span>
                      </div>
                      {dish.description === null ? null : (
                        <p className="text-sm text-foreground-muted">{dish.description}</p>
                      )}
                      {dish.popular || !dish.available || labels.length > 0 ? (
                        <ul aria-label={copy.marks} className="flex flex-wrap gap-1.5">
                          {dish.popular ? (
                            <li>
                              <Badge>{copy.popular}</Badge>
                            </li>
                          ) : null}
                          {dish.available ? null : (
                            <li>
                              <Badge>{copy.unavailable}</Badge>
                            </li>
                          )}
                          {labels.map((label) => (
                            <li key={label}>
                              <Badge>{label}</Badge>
                            </li>
                          ))}
                        </ul>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      ))}
    </section>
  );
}
