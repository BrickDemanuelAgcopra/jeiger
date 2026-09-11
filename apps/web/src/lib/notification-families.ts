import type { NotificationCategory } from '@jeiger/contracts';

/**
 * The one trigger family whose messages ignore the preference switches.
 *
 * `NOTIFICATION_TEMPLATES` marks exactly the Account family `transactional`,
 * and a transactional template is sent regardless of what somebody has turned
 * off — verification links, sign-in codes, security alerts, the deletion mail
 * and billing failures. The preference screen renders that family's switches as
 * inapplicable rather than as controls that quietly do nothing.
 *
 * **Not in `lib/server/`**, deliberately: a Client Component needs it, and a
 * constant imported from a `server-only` module drags the whole server seam —
 * the API client, the session reader, the env parser — into the browser bundle.
 * The build says so; the typechecker does not.
 */
export const TRANSACTIONAL_CATEGORY: NotificationCategory = 'account';
