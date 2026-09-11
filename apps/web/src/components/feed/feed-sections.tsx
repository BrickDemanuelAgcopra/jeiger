/**
 * The CMS bands above the masonry (feature map §6, "CMS hero & sections";
 * §35 "Homepage hero, headings, sections").
 *
 * ## Nothing fills these until P90, and the component exists anyway
 *
 * `FeedSectionSchema` says so in its own header: the shape is on the wire now
 * "because the alternative is a second request the client makes only once the
 * CMS exists — which means P29's home page gets rebuilt when it arrives".
 * `apps/api`'s `FeedSectionRegistry` has no provider registered, so the array
 * is empty and this renders nothing.
 *
 * A server component, not a client one: a band is a heading, an image and a
 * link, and none of that needs the browser.
 *
 * ## `href` is a path, never an absolute URL
 *
 * `DeepLinkTemplateSchema`'s rule, restated by the schema's own comment. This
 * component enforces it rather than trusting it: a band whose `href` is an
 * absolute URL is rendered as text instead of as a link, because CMS content is
 * the one thing on this page an administrator types and an off-site link on the
 * home page of a directory is an open redirect with a banner attached.
 */

import Link from 'next/link';
import type { FeedSection } from '@jeiger/contracts';

export interface FeedSectionsProps {
  readonly sections: readonly FeedSection[];
  /** Render the bands scheduled for this position. `0` is above the grid. */
  readonly position: number;
}

export function FeedSections({
  sections,
  position,
}: FeedSectionsProps): React.JSX.Element | null {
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

function FeedBand({ section }: { readonly section: FeedSection }): React.JSX.Element {
  const heading = (
    <>
      <h2 className="text-heading-sm">{section.title}</h2>
      {section.subtitle === null ? null : (
        <p className="text-sm text-foreground-muted">{section.subtitle}</p>
      )}
    </>
  );

  return (
    <section
      aria-labelledby={`feed-section-${section.key}`}
      className="flex flex-col gap-2 rounded-lg border border-border bg-surface-muted p-6"
    >
      <div id={`feed-section-${section.key}`}>
        {isSafePath(section.href) ? (
          // `next/link` with a typed route would reject an arbitrary string, so
          // the band links through `href` as a plain string — which is what a
          // CMS-authored path is. The guard above is what makes that safe.
          <Link href={section.href} className="underline-offset-4 hover:underline">
            {heading}
          </Link>
        ) : (
          heading
        )}
      </div>

      {section.imageUrl === null ? null : (
        // Not `next/image`: a CMS URL is not necessarily on a host
        // `remotePatterns` allows, and the optimiser fails the whole render
        // rather than the one image. `loading="lazy"` and explicit dimensions
        // are what a band actually needs.
        <img
          src={section.imageUrl}
          alt=""
          loading="lazy"
          decoding="async"
          className="max-h-48 w-full rounded-md object-cover"
        />
      )}
    </section>
  );
}

/**
 * A same-origin absolute path, and nothing else.
 *
 * The `safeReturnTo` rule, applied to editorial content: never `//`, which a
 * browser reads as a protocol-relative URL to another host, and never a
 * backslash, which some parsers normalise into one.
 */
function isSafePath(href: string | null): href is string {
  if (href === null) return false;
  if (!href.startsWith('/')) return false;
  if (href.startsWith('//')) return false;
  return !href.includes('\\');
}
