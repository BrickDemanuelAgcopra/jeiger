/**
 * The word an operator types to take the platform offline.
 *
 * In its own module and not beside the action, because a `'use server'` file
 * **may only export async functions** — every export of one becomes an RPC
 * endpoint, so a plain `const` beside them makes Next reject the whole module's
 * exports with "The module has no exports at all". That failure surfaces at
 * build time as a missing import somewhere else entirely, which is a confusing
 * way to learn the rule.
 *
 * It is shared rather than duplicated because the form renders it in a label
 * and the action compares against it, and a console that asked for one word and
 * accepted another would be a confirmation step that confirms nothing.
 */
export const MAINTENANCE_CONFIRMATION = 'MAINTENANCE';
