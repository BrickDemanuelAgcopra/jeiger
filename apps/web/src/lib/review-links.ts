import type { Route } from 'next';
import type { ReviewEntityType } from '@jeiger/contracts';

/**
 * Where a review's subject lives on this site, or `null` (`REV-1`, `REV-2`).
 *
 * `ReviewSchema` carries `entityType` and `entityId` and no name, slug or
 * link: a review is written *at* something and the wire says which, but it is
 * the reading surface's job to know where that something has a page.
 *
 * The id works in place of a slug for all three linked kinds — `GET
 * /businesses/:idOrSlug` and `GET /groups/:idOrSlug` take either, and an event
 * page is an id already — so nothing here has to resolve a name first.
 *
 * **A product has no page of its own** and gets `null` rather than a guess.
 * Its reviews live under the listing's products tab, which needs the business
 * id this review does not carry; a link built from the product id would be a
 * 404, and a link is a promise about where it goes.
 */
export function reviewEntityHref(entityType: ReviewEntityType, entityId: string): Route | null {
  const id = encodeURIComponent(entityId);
  switch (entityType) {
    case 'business':
      return `/biz/${id}` as Route;
    case 'event':
      return `/events/${id}` as Route;
    case 'group':
      return `/groups/${id}` as Route;
    case 'product':
      return null;
  }
}
