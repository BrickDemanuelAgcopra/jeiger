/**
 * TASK-319 · `ads.restricted_category_ids`, asked at both ways a business
 * buys advertising: when an auction campaign is submitted
 * (`CampaignService.submit`) and when a promotion is bought
 * (`PromotionService.purchase`). One function, so the two cannot come to read
 * the list differently.
 */

import type { AdSubject } from '@jeiger/contracts';

import type { ConfigStore } from '../../config/config-store.service.js';
import { AdsRejectedError } from '../ads.errors.js';
import type { AdSubjectsService } from './ad-subjects.service.js';

/**
 * What is filed under a restricted category, or under anything below one, is
 * not advertised. The list ships empty, and then nothing is asked at all: the
 * listing's categories are not read.
 *
 * @throws AdsRejectedError `restricted_category`
 */
export async function assertAllowedToAdvertise(
  config: Pick<ConfigStore, 'get'>,
  subjects: Pick<AdSubjectsService, 'listingOf' | 'categoryLineageOf'>,
  subject: AdSubject,
): Promise<void> {
  const restricted = await config.get('ads.restricted_category_ids');
  if (restricted.length === 0) return;
  const listingId = subject.type === 'business' ? subject.id : await subjects.listingOf(subject);
  if (listingId === null) return;
  const lineage = await subjects.categoryLineageOf(listingId);
  if (lineage.some((id) => restricted.includes(id))) {
    throw new AdsRejectedError(
      'restricted_category',
      'Advertising is not offered for this kind of business.',
    );
  }
}
