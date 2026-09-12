'use server';

/**
 * The Masonry Rules write (`HOME-7`, PDD §7, feature map §40 Home Feed).
 *
 * One action, because there is one route: `PUT /admin/feed/rules`. Each named
 * field is one `ConfigStore.set` on the API side, validated against the
 * catalogue and audited — so this is not nine writes pretending to be one, it
 * is one request the API fans out and records individually.
 *
 * ## Four of the nine cannot be regional, and the API says so with a 400
 *
 * `columns`, `pageSize`, `maxRankedItems` and `orderCacheSeconds` are
 * platform-wide: a column ladder is a layout decision and a page size is a
 * contract with every client. Naming a region alongside one is a refusal rather
 * than a silent global write, which is the failure that would otherwise have an
 * operator "fix" one region and change every region. The form disables those
 * four when a region is selected and this re-checks, because a disabled input
 * is a suggestion and an action is a public endpoint.
 *
 * ## A change is felt when the cached ordering expires, not sooner
 *
 * Orderings are not swept; they lapse after `feed.order_cache_seconds`. The
 * success message says the number the API just reported rather than claiming
 * the feed has already changed.
 */

import { revalidatePath } from 'next/cache';
import { FeedRulesWriteSchema, MASONRY_GLOBAL_REGION } from '@jeiger/contracts';

import { failure, fromZod, success, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';

/**
 * The form inputs that belong to the four platform-wide rules.
 *
 * Keyed by the rule the API would name in its 400, so a message written from
 * this says `columns` rather than `columnsSm` — which is the word an operator
 * has to search the catalogue for.
 */
const PLATFORM_WIDE_INPUTS: Readonly<Record<string, readonly string[]>> = {
  columns: ['columnsSm', 'columnsMd', 'columnsLg', 'columnsXl', 'colMinPx', 'gapPx'],
  pageSize: ['pageSize'],
  maxRankedItems: ['maxRankedItems'],
  orderCacheSeconds: ['orderCacheSeconds'],
};

export interface FeedRulesWriteResult {
  readonly region: string;
  readonly takesEffectWithinSeconds: number;
}

export async function setFeedRulesAction(
  _previous: ActionResult<FeedRulesWriteResult> | undefined,
  form: FormData,
): Promise<ActionResult<FeedRulesWriteResult>> {
  const guard = await authorise(form, 'permission.feed.edit');
  if (!guard.ok) return guard;

  const region = text(form, 'region') ?? MASONRY_GLOBAL_REGION;
  const scoped = region !== MASONRY_GLOBAL_REGION;

  /*
   * `weights` is sent whole, never per-term. It is one `config` value
   * (`feed.masonry_weights`) and `ConfigStore.set` replaces it, so a partial
   * object would zero the four terms an operator did not type. The five inputs
   * are always rendered with their current values for the same reason, and a
   * blank one is a validation error rather than a silent zero.
   */
  const body: Record<string, unknown> = {
    weights: {
      featured: number(form, 'weightFeatured'),
      freshness: number(form, 'weightFreshness'),
      proximity: number(form, 'weightProximity'),
      imageQuality: number(form, 'weightImageQuality'),
      engagement: number(form, 'weightEngagement'),
    },
    featuredRatio: number(form, 'featuredRatio'),
    freshnessHalfLifeHours: number(form, 'freshnessHalfLifeHours'),
    proximityRadiusKm: number(form, 'proximityRadiusKm'),
    seedRotationHours: number(form, 'seedRotationHours'),
  };

  if (!scoped) {
    body['columns'] = {
      sm: number(form, 'columnsSm'),
      md: number(form, 'columnsMd'),
      lg: number(form, 'columnsLg'),
      xl: number(form, 'columnsXl'),
      colMinPx: number(form, 'colMinPx'),
      gapPx: number(form, 'gapPx'),
    };
    body['pageSize'] = number(form, 'pageSize');
    body['maxRankedItems'] = number(form, 'maxRankedItems');
    body['orderCacheSeconds'] = number(form, 'orderCacheSeconds');
  } else {
    /*
     * Re-checked here rather than trusted from the form. A disabled input is a
     * suggestion to a browser; a Server Action is a public POST endpoint, and
     * the whole point of step 3 in the guard is that its only caller sitting on
     * a gated page protects nothing.
     */
    const smuggled = Object.entries(PLATFORM_WIDE_INPUTS)
      .filter(([, inputs]) => inputs.some((input) => form.get(input) !== null))
      .map(([rule]) => rule);
    if (smuggled.length > 0) {
      return failure(
        `${smuggled.join(', ')} ${smuggled.length === 1 ? 'is a' : 'are'} platform-wide setting${
          smuggled.length === 1 ? '' : 's'
        } and cannot be scoped to a region.`,
      );
    }
  }

  const parsed = FeedRulesWriteSchema.safeParse(body);
  if (!parsed.success) return fromZod(parsed.error, 'Those rules could not be saved.');

  try {
    const resolved = await apiFetch<{ takesEffectWithinSeconds: number }>({
      method: 'PUT',
      path: `/admin/feed/rules${scoped ? `?region=${encodeURIComponent(region)}` : ''}`,
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });

    revalidatePath('/home-feed/masonry-rules');
    return success({ region, takesEffectWithinSeconds: resolved.takesEffectWithinSeconds });
  } catch (error) {
    if (error instanceof ApiError) {
      return failure(error.envelope.message, { fieldErrors: error.fieldErrors, code: error.code });
    }
    return failure('Those rules could not be saved.');
  }
}

function text(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

/**
 * A numeric field, or `undefined` when it was left empty.
 *
 * `undefined` means "do not write this key", which is what `FeedRulesWrite`'s
 * all-optional shape means. `Number('')` is `0` and would silently zero a
 * weight, which is the one mistake this form must not make.
 */
function number(form: FormData, name: string): number | undefined {
  const value = text(form, name);
  return value === undefined ? undefined : Number(value);
}
