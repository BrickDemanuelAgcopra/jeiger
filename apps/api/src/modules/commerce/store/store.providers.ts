/**
 * The store-billing providers (P78), gathered so `CommerceModule` lists one
 * array and the integration suite can override the two verifiers by token.
 */

import { fileURLToPath } from 'node:url';

import type { Provider } from '@nestjs/common';

import { EnvService } from '../../../env/env.service.js';
import { AdminStoreParityController } from './admin-store-parity.controller.js';
import { APPLE_SIGNED_DATA, appleSignedDataFromEnv } from './apple-signed-data.js';
import { AppStoreClient, APP_STORE_GATEWAY } from './app-store.gateway.js';
import {
  GOOGLE_PUSH_VERIFIER,
  GooglePushVerifier,
  googleFederatedCertificates,
} from './google-push-verifier.js';
import { MeStoreController } from './me-store.controller.js';
import { PlayClient, PLAY_GATEWAY } from './play.gateway.js';
import { StoreAccountStore } from './store-account.store.js';
import { StoreBillingService } from './store-billing.service.js';
import { StoreWebhookController } from './store-webhook.controller.js';

/**
 * Apple's public roots, committed beside the API. `apps/api/assets/apple-roots`
 * from both `src/modules/commerce/store` and `dist/modules/commerce/store`.
 */
export const DEFAULT_APPLE_ROOTS_DIR = fileURLToPath(
  new URL('../../../../assets/apple-roots', import.meta.url),
);

export const STORE_CONTROLLERS = [
  MeStoreController,
  StoreWebhookController,
  AdminStoreParityController,
];

export const STORE_PROVIDERS: Provider[] = [
  StoreAccountStore,
  StoreBillingService,
  AppStoreClient,
  { provide: APP_STORE_GATEWAY, useExisting: AppStoreClient },
  PlayClient,
  { provide: PLAY_GATEWAY, useExisting: PlayClient },
  {
    provide: APPLE_SIGNED_DATA,
    inject: [EnvService],
    useFactory: (env: EnvService) =>
      appleSignedDataFromEnv({
        bundleId: env.optional('APPLE_BUNDLE_ID'),
        appAppleId: env.optional('APPLE_APP_APPLE_ID'),
        rootsDir: env.optional('APPLE_ROOT_CERTS_DIR') ?? DEFAULT_APPLE_ROOTS_DIR,
        onlineChecks: env.optional('APPLE_ONLINE_CHECKS') !== 'false',
      }),
  },
  {
    provide: GOOGLE_PUSH_VERIFIER,
    inject: [EnvService],
    useFactory: (env: EnvService) =>
      new GooglePushVerifier({
        audience: env.optional('GOOGLE_RTDN_AUDIENCE'),
        serviceAccount: env.optional('GOOGLE_RTDN_SERVICE_ACCOUNT'),
        certificates: googleFederatedCertificates(),
      }),
  },
];
