/**
 * Why a social sign-in did not finish (`AUTH-1`): the closed list
 * `/auth/oauth/:provider/callback` puts in `/login?oauth=` and the sign-in page
 * words through `auth.social.refused`. The API's own reasons, plus the two the
 * callback decides itself — the person cancelled at the provider, or anything
 * else went wrong.
 */

import { OAUTH_DENY_REASONS } from '@jeiger/contracts';

export const OAUTH_LANDINGS = [...OAUTH_DENY_REASONS, 'cancelled', 'failed'] as const;
export type OauthLanding = (typeof OAUTH_LANDINGS)[number];
