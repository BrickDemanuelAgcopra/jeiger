/**
 * Where `SRCH-2`'s AI review highlights will go (feature map §5, "AI review
 * highlights in results").
 *
 * ## It renders nothing, and it exists anyway
 *
 * P84 owns the generated summary. The slot is here now for the reason
 * `FeedSectionSchema` gives about CMS bands: the alternative is that the search
 * page gets rebuilt when the feature arrives, and the layout decision — where
 * a highlight sits relative to the result it summarises — gets made twice.
 *
 * What it does *not* do is invent a shape. `BIZ-6`'s "AI snippet" is already a
 * field on `SearchResultCard`, filled today with OpenSearch's matched
 * fragments, and its own comment says the generated summary "will replace the
 * contents of this field rather than add a second one". So the per-result
 * highlight has a home already and needs no slot.
 *
 * What has no home is the *page-level* band — "what people are saying about
 * places matching this search" — and that is this. It takes the query so a
 * later implementation has what it needs without changing the call site.
 */

import type { SearchQuery } from '@jeiger/contracts';

export interface AiHighlightSlotProps {
  readonly query: SearchQuery;
  readonly resultCount: number;
}

export function AiHighlightSlot(_props: AiHighlightSlotProps): React.JSX.Element | null {
  /*
   * Deliberately not a placeholder card, a shimmer, or a "coming soon" panel.
   * An empty slot costs a reader nothing; a box promising a feature that does
   * not exist costs them attention on every search.
   *
   * `AI-1`'s kill switch means this must also render nothing when the model is
   * unavailable, so "nothing" is a state the finished version needs too.
   */
  return null;
}
