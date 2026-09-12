/**
 * The team form's shape, and the eight roles §38 names.
 *
 * ## The roles come from the catalogue, not from a list here
 *
 * `BUSINESS_ROLE_KEYS` below is derived from `ROLES` in `@jeiger/contracts` —
 * every role whose scope is `business`. A hard-coded list would be a ninth
 * place the eight roles are written down, and the one that goes stale when a
 * role is added.
 *
 * Their **labels and descriptions** come from the catalogue too, which is what
 * lets the form say what "Marketing" can actually do rather than leaving
 * somebody to guess from the word.
 *
 * ## Per-module access narrows, never widens
 *
 * `permissionsForGrants` applies each grant's `modules` when it resolves what
 * the grant confers, so selecting "billing" for a Manager — who holds no
 * billing permission — leaves them with nothing rather than with billing. The
 * form says so, because a control that silently does nothing is worse than one
 * that explains itself.
 */

import { BUSINESS_MODULES, ROLES, type BusinessModule } from '@jeiger/contracts';
import { z } from 'zod';

/** §38's "Owner → Administrator → … → Billing Only", from the catalogue. */
export const BUSINESS_ROLES = ROLES.filter((definition) => definition.scope === 'business');

export const BUSINESS_ROLE_KEYS: readonly string[] = BUSINESS_ROLES.map(
  (definition) => definition.key,
);

export { BUSINESS_MODULES };
export type { BusinessModule };

export const TeamGrantSchema = z
  .object({
    userId: z.uuid('That is not a JEIGER account id.'),
    role: z.string().refine((value) => BUSINESS_ROLE_KEYS.includes(value), {
      message: 'That is not a business role.',
    }),
    jobTitle: z.string().trim().min(1).max(120).optional(),
    locationIds: z.array(z.uuid()).max(100).optional(),
    modules: z.array(z.enum(BUSINESS_MODULES)).max(BUSINESS_MODULES.length).optional(),
  })
  .strict();
export type TeamGrant = z.infer<typeof TeamGrantSchema>;

/** The label and description the catalogue gives a role, for the picker. */
export function roleOption(key: string): { label: string; description: string } | undefined {
  const definition = BUSINESS_ROLES.find((entry) => entry.key === key);
  if (definition === undefined) return undefined;
  return { label: definition.label, description: definition.description };
}
