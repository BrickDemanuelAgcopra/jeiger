import 'server-only';

/**
 * The facts a covered photograph's controls need, assembled once per render
 * (`MED-1`, P85a).
 *
 * ## Why a helper rather than four props per surface
 *
 * `SensitivePhoto` draws report, block and delete from a bag of optional facts
 * — deliberately, because which of them is *true* is the surface's knowledge
 * and not the wire's. What is the same everywhere is the two things every one
 * of them needs: this page's CSRF token, and the reasons an administrator has
 * catalogued for a photo report. Four surfaces resolving those by hand is four
 * places to forget one.
 *
 * ## It costs nothing on a page with no covered photograph
 *
 * `sensitive: false` returns `undefined` before either read happens. A gallery
 * of sixty ordinary photographs therefore makes no extra request at all, and
 * the controls only exist where there is a cover for them to belong to.
 *
 * ## The reasons are read once per render, not once per photograph
 *
 * `cache()` is React's per-request memo, so a deck of ten candidates and a
 * gallery of sixty each cost one `GET /report-reasons`. Without it the helper
 * would have turned "a page has covered photographs" into "a page makes sixty
 * identical round trips", which is the kind of thing that only shows up under
 * load.
 */

import { cache } from 'react';

import type { PhotoSafety } from '@/components/media/sensitive-photo';
import { reportReasons } from '@/lib/server/content';
import { csrfToken } from '@/lib/server/csrf';
import { hasSessionCookie } from '@/lib/server/session';

/** `report_reasons` for a photo report, once per render pass. */
const mediaReportReasons = cache(async () => reportReasons('media'));

export async function photoSafetyFor(options: {
  readonly mediaId: string;
  /** Skip everything when the item is not covered. */
  readonly sensitive: boolean;
  /** The account the photograph belongs to, where the owner is a person. */
  readonly ownerUserId?: string | undefined;
  /** Whether this surface knows the viewer may delete it. */
  readonly canDelete?: boolean;
  /** The path to re-render after a delete. */
  readonly returnTo?: string;
}): Promise<PhotoSafety | undefined> {
  if (!options.sensitive) return undefined;

  // Every control behind the cover writes, and every write needs an account.
  // A signed-out visitor gets the cover and nothing under it, which is honest:
  // there is nothing they could press that would not be a 401.
  if (!(await hasSessionCookie())) return undefined;

  const [csrf, reasons] = await Promise.all([csrfToken(), mediaReportReasons()]);

  return {
    csrf,
    mediaId: options.mediaId,
    reportReasons: reasons,
    ...(options.ownerUserId === undefined ? {} : { ownerUserId: options.ownerUserId }),
    ...(options.canDelete === undefined ? {} : { canDelete: options.canDelete }),
    ...(options.returnTo === undefined ? {} : { returnTo: options.returnTo }),
  };
}

/**
 * The same, for a list — a deck, a grid of candidates, a gallery page.
 *
 * Keyed by whatever the caller draws its rows on (a person, a photograph),
 * because the id a list renders by is not always the media id. Entries whose
 * photograph is not covered are simply absent from the map, which is the same
 * `undefined` a single call answers and the same "no controls" the component
 * renders from it.
 */
export async function photoSafetyByKey(
  entries: readonly {
    readonly key: string;
    readonly mediaId: string;
    readonly sensitive: boolean;
    readonly ownerUserId?: string | undefined;
    readonly canDelete?: boolean;
    readonly returnTo?: string;
  }[],
): Promise<ReadonlyMap<string, PhotoSafety>> {
  const covered = entries.filter((entry) => entry.sensitive);
  if (covered.length === 0) return new Map();

  const resolved = await Promise.all(
    covered.map(async (entry) => [entry.key, await photoSafetyFor(entry)] as const),
  );

  return new Map(resolved.filter((pair): pair is [string, PhotoSafety] => pair[1] !== undefined));
}
