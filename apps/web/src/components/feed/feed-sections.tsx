/**
 * The CMS bands above the masonry (feature map §6, "CMS hero & sections";
 * §35 "Homepage hero, headings, sections … featured …, Hot & New,
 * collections, city guides, editorial stories, banners, testimonials").
 *
 * ## P90 fills them; P90b draws their kinds
 *
 * `modules/cms` registers a provider into the API's `FeedSectionRegistry`, and
 * a band arrives with a `kind` — how to draw it — and `items`, each written by
 * the editor (PRD §12 q729): nothing here fetches anything about a featured
 * business. `cmsBandLayout` maps the fifteen kinds onto six layouts.
 *
 * The bands ride `GET /feed/masonry`, which is per viewer and not cached here,
 * so a publish is on the next home page without any tag to expire.
 *
 * A server component, not a client one: a band is headings, images and links,
 * and none of that needs the browser.
 *
 * ## `href` is a path, never an absolute URL
 *
 * `CmsPathSchema` refused anything else at publish, and this component enforces
 * it rather than trusting it (`isSafeCmsPath`): a band whose `href` is not a
 * same-origin path is rendered as text instead of as a link, because an
 * off-site link on the home page of a directory is an open redirect with a
 * banner attached.
 *
 * ## Images are URLs already
 *
 * The provider resolved each media id through `MEDIA_CARDS` (approved only).
 * Not `next/image`: a CMS URL is not necessarily on a host `remotePatterns`
 * allows, and the optimiser fails the whole render rather than the one image.
 */

import Link from 'next/link';
import type { Route } from 'next';
import type { FeedSection, FeedSectionItem } from '@jeiger/contracts';

import { cmsBandLayout, isSafeCmsPath, keyedByContent, type CmsBandLayout } from '@/lib/cms-view';

export interface FeedSectionsProps {
  readonly sections: readonly FeedSection[];
  /** Render the bands scheduled for this position. `0` is above the grid. */
  readonly position: number;
}

export function FeedSections({ sections, position }: FeedSectionsProps): React.JSX.Element | null {
  const here = sections.filter((section) => section.afterPosition === position);
  if (here.length === 0) return null;

  return (
    <>
      {here.map((section) => (
        <FeedBand key={section.key} section={section} />
      ))}
    </>
  );
}

const BAND_CLASSES: Readonly<Record<CmsBandLayout, string>> = {
  hero: 'flex flex-col gap-4 rounded-lg bg-surface-muted p-8',
  heading: 'flex flex-col gap-1',
  banner: 'flex flex-col gap-3 overflow-hidden rounded-lg border border-border',
  quotes: 'flex flex-col gap-3',
  cards: 'flex flex-col gap-3',
  section: 'flex flex-col gap-2 rounded-lg border border-border bg-surface-muted p-6',
};

function FeedBand({ section }: { readonly section: FeedSection }): React.JSX.Element {
  const layout = cmsBandLayout(section.kind);
  const headingId = `feed-section-${section.key}`;
  // An `h2` whatever it looks like: the page's own title is the `h1`.
  const title = (
    <h2 id={headingId} className={layout === 'hero' ? 'type-h1' : 'type-h3'}>
      {section.title}
    </h2>
  );

  return (
    <section
      aria-labelledby={headingId}
      data-band={section.key}
      data-band-layout={layout}
      className={BAND_CLASSES[layout]}
    >
      {layout === 'banner' ? <BandImage url={section.imageUrl} tall /> : null}
      <div
        className={layout === 'banner' ? 'flex flex-col gap-1 px-6 pb-6' : 'flex flex-col gap-1'}
      >
        {isSafeCmsPath(section.href) ? (
          // A CMS-authored path is a plain string, not a typed route; the guard
          // above is what makes linking it safe.
          <Link href={section.href as Route} className="underline-offset-4 hover:underline">
            {title}
          </Link>
        ) : (
          title
        )}
        {section.subtitle === null ? null : (
          <p
            className={
              layout === 'hero' ? 'text-lg text-foreground-muted' : 'text-sm text-foreground-muted'
            }
          >
            {section.subtitle}
          </p>
        )}
      </div>
      {layout === 'hero' || layout === 'section' ? <BandImage url={section.imageUrl} /> : null}
      {layout === 'cards' ? <BandCards items={section.items} /> : null}
      {layout === 'quotes' ? <BandQuotes items={section.items} /> : null}
    </section>
  );
}

function BandImage({
  url,
  tall = false,
}: {
  readonly url: string | null;
  readonly tall?: boolean;
}): React.JSX.Element | null {
  if (url === null) return null;
  return (
    <img
      src={url}
      alt=""
      loading="lazy"
      decoding="async"
      className={`w-full rounded-md object-cover ${tall ? 'max-h-72' : 'max-h-48'}`}
    />
  );
}

/** A row of editor-written cards: an image, a title, a line, a link. */
function BandCards({
  items,
}: {
  readonly items: readonly FeedSectionItem[];
}): React.JSX.Element | null {
  if (items.length === 0) return null;
  return (
    <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
      {keyedByContent(items, itemText).map(({ key, value: item }) => {
        const body = (
          <>
            {item.imageUrl === null ? null : (
              <img
                src={item.imageUrl}
                alt=""
                loading="lazy"
                decoding="async"
                className="aspect-[4/3] w-full rounded-md object-cover"
              />
            )}
            <span className="font-semibold">{item.title}</span>
            {item.subtitle === null ? null : (
              <span className="text-sm text-foreground-muted">{item.subtitle}</span>
            )}
          </>
        );
        return (
          <li key={key} className="flex flex-col gap-2">
            {isSafeCmsPath(item.href) ? (
              <Link
                href={item.href as Route}
                className="flex flex-col gap-2 underline-offset-4 hover:underline"
              >
                {body}
              </Link>
            ) : (
              body
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** Testimonials: each item's title is the quotation and its subtitle who said it. */
function BandQuotes({
  items,
}: {
  readonly items: readonly FeedSectionItem[];
}): React.JSX.Element | null {
  if (items.length === 0) return null;
  return (
    <ul className="grid gap-4 sm:grid-cols-2">
      {keyedByContent(items, itemText).map(({ key, value: item }) => (
        <li key={key}>
          <figure className="flex h-full flex-col gap-2 rounded-lg border border-border p-4">
            <blockquote className="whitespace-pre-line">{item.title}</blockquote>
            {item.subtitle === null ? null : (
              <figcaption className="text-sm text-foreground-muted">{item.subtitle}</figcaption>
            )}
          </figure>
        </li>
      ))}
    </ul>
  );
}

/** An item's key text: items carry no id, and a band is only ever re-rendered whole. */
function itemText(item: FeedSectionItem): string {
  return `${item.title}|${item.href ?? ''}`;
}
