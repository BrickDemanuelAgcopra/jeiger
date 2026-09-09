/**
 * The DI token the moderation pipeline is bound to.
 *
 * A token rather than a class, for the same reason `GEO_FETCH` is one: P85
 * replaces the implementation, and every caller must keep injecting the same
 * thing. Its own file so that binding it does not mean importing the current
 * implementation — the module that swaps it should not have to import what it
 * is swapping out.
 */

export const MODERATION_PIPELINE = Symbol('MODERATION_PIPELINE');
