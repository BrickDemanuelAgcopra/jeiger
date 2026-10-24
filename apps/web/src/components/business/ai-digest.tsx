/**
 * `AI-1` · feature map §33 — the listing's generated digest (P84b, surfaced
 * here by P84e).
 *
 * Three things one model call produced from the reviews a listing already has:
 * a paragraph, the phrases readers keep using, and the listing's *own*
 * products they keep naming. `BusinessDigestService` writes them into
 * `business_ai_digests` on its own schedule and `GET /businesses/:idOrSlug`
 * hands them back; nothing here computes anything.
 *
 * ## It is beside the listing's own words, never instead of them
 *
 * `description`, `specialties` and `history` are the business's. This is a
 * machine's reading of what *other people* said about it, so it is its own
 * section, under its own heading, with the attribution line attached — the
 * business did not write it and a reader who assumed otherwise would be
 * reading a paragraph nobody stands behind.
 *
 * ## Nothing here is a gate
 *
 * `digest` is `null` for a listing that has none, for a deployment with
 * `ai_business_digest` off and for one with `ai.enabled` off, and the API
 * collapses all three on purpose: a reader can act on none of them. So the
 * only question this component asks is "is there anything to show?". Turning
 * AI off stops the paragraph appearing everywhere at once, which is what a
 * kill switch is for (ADR-097 §5).
 *
 * ## Each part renders on its own
 *
 * The three fail independently — a model that wrote a good summary and could
 * cite no review for any highlight produced a good summary — so each block is
 * asked for separately and the section renders when any of them answered.
 */

import Link from 'next/link';
import { getFormatter, getTranslations } from 'next-intl/server';
import type { BusinessDigest } from '@jeiger/contracts';
import { glassPanel } from '@/lib/glass';

export async function BusinessAiDigest({
  digest,
  reviewsHref,
}: {
  readonly digest: BusinessDigest;
  /** The reviews tab — where the phrases below came from. */
  readonly reviewsHref: string;
}): Promise<React.JSX.Element | null> {
  const [t, format] = await Promise.all([getTranslations('business.digest'), getFormatter()]);

  const hasSomething =
    digest.summary !== null || digest.highlights.length > 0 || digest.offerings.length > 0;
  if (!hasSomething) return null;

  return (
    <section
      aria-labelledby="ai-digest-heading"
      data-testid="ai-digest"
      className={glassPanel('flex flex-col gap-3 p-5 sm:p-6')}
    >
      <h2 id="ai-digest-heading" className="type-h3">
        {t('heading')}
      </h2>

      {digest.summary === null ? null : (
        // Plain text through React, so it is escaped. What the model returned
        // is a paragraph and never markup, and rendering it as any would make
        // a vendor's output part of this page's DOM.
        <p data-testid="ai-summary" className="text-sm whitespace-pre-line">
          {digest.summary}
        </p>
      )}

      {digest.highlights.length === 0 ? null : (
        <div className="flex flex-col gap-2">
          <h3 className="type-label text-foreground-subtle">{t('highlightsHeading')}</h3>
          {/*
            Quoted, because each phrase is one reviewers used — `reviewId` is on
            every one of them and an uncitable highlight is dropped rather than
            stored. One link to the tab underneath rather than a link per row:
            the reviews list paginates, so a per-review anchor would land on
            nothing for most of them, and five links all reading "from a review"
            are five identical stops for a screen reader.
          */}
          <ul data-testid="ai-highlights" className="flex flex-wrap gap-2 text-sm">
            {digest.highlights.map((highlight) => (
              <li
                key={highlight.reviewId}
                className="rounded-full border border-border px-3 py-1 text-foreground-muted"
              >
                {t('quoted', { text: highlight.text })}
              </li>
            ))}
          </ul>
          <Link href={reviewsHref} className="text-sm underline underline-offset-4">
            {t('readReviews')}
          </Link>
        </div>
      )}

      {digest.offerings.length === 0 ? null : (
        <div className="flex flex-col gap-2">
          <h3 className="type-label text-foreground-subtle">{t('offeringsHeading')}</h3>
          {/*
            The name is the **platform's**, copied from `products.name` — the
            model picked a row by tag and never reworded it, because a dish
            that reads like a real one and is not on the menu is found out by
            ordering it (PRD §12 q591).
          */}
          <ul data-testid="ai-offerings" className="flex flex-col gap-1 text-sm">
            {digest.offerings.map((offering) => (
              <li key={offering.productId} className="flex flex-wrap gap-x-2">
                <span className="font-medium">{offering.name}</span>
                <span className="text-foreground-muted">{offering.why}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/*
        Attached to the section rather than optional, and it says *when*: a
        digest is rebuilt on a schedule, so this paragraph is as old as its
        date and never "live" (`BusinessDigestSchema.generatedAt`).
      */}
      <p data-testid="ai-attribution" className="type-caption text-foreground-subtle">
        {t('attribution', { date: format.dateTime(new Date(digest.generatedAt), 'short') })}
      </p>
    </section>
  );
}
