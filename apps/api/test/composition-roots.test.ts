/**
 * The four composition roots resolve.
 *
 * PDD §16 gives `api-core`, `api-worker`, `notification-worker` and `indexer`
 * their own images, and each is a different subset of the same provider graph. That is
 * exactly the arrangement in which a dependency can be satisfied in one process
 * and missing in another — and the failure is not subtle when it happens, it is
 * a container that will not start.
 *
 * This test exists because that bug shipped once during P12: adding a
 * data-rights contributor to `NotificationModule` gave it a dependency on a
 * `@Global()` module that `NotificationWorkerModule` did not import, and nothing
 * noticed until the integration suite booted the worker minutes later. A
 * `compile()` per root catches it in seconds, on every `pnpm test`, with no
 * Docker.
 *
 * `compile()` rather than `init()`, deliberately: it constructs every provider
 * and resolves every dependency, which is the property under test, and it does
 * **not** run `onApplicationBootstrap` — so nothing opens a socket, reads a key
 * file or touches a store. What this asserts is that the graph is wired, not
 * that the stores are up; readiness is what covers the second.
 */

import { Test } from '@nestjs/testing';
import { afterEach, describe, expect, it } from 'vitest';

import { ApiWorkerModule } from '../src/api-worker.module.js';
import { AppModule } from '../src/app.module.js';
import { IndexerModule } from '../src/indexer.module.js';
import { NotificationWorkerModule } from '../src/notification-worker.module.js';
import { EMAIL_ADS } from '../src/modules/ads/email/email-ads.port.js';
import { MarketingCampaignService } from '../src/modules/notification/campaigns/campaign.service.js';

/** Every deployable whose graph is a Nest module, and the image it becomes. */
const ROOTS = [
  ['api-core', AppModule],
  ['api-worker', ApiWorkerModule],
  ['notification-worker', NotificationWorkerModule],
  // P21. The fourth and last of PDD §16's Nest deployables: `worker-entrypoint.ts`'s
  // placeholder is gone, so every image in `images.json` that runs Node now has
  // a real graph and is swept here.
  ['indexer', IndexerModule],
] as const;

let compiled: { close(): Promise<void> } | undefined;

afterEach(async () => {
  await compiled?.close();
  compiled = undefined;
});

describe('composition roots (PDD §16)', () => {
  it.each(ROOTS)(
    '%s resolves every provider it registers',
    async (_image, root) => {
      // A missing `@Global()` import throws here with the provider's name and the
      // index of the argument it could not satisfy — which is the whole value.
      compiled = await Test.createTestingModule({ imports: [root] }).compile();
      expect(compiled).toBeDefined();
    },
    60_000,
  );
});

/*
 * P106e · `EMAIL_ADS` is injected `@Optional()` by the newsletter's sender, so a
 * root that failed to supply it would still compile — and send every newsletter
 * without the advertising it sold. Both roots that send it must hand it over.
 */
describe('the newsletter sender gets EMAIL_ADS', () => {
  it.each([
    ['api-core', AppModule],
    ['api-worker', ApiWorkerModule],
  ] as const)(
    '%s',
    async (_image, root) => {
      const moduleRef = await Test.createTestingModule({ imports: [root] }).compile();
      compiled = moduleRef;
      const sender = moduleRef.get(MarketingCampaignService);
      expect(Reflect.get(sender, 'emailAds')).toBe(moduleRef.get(EMAIL_ADS));
    },
    60_000,
  );
});
