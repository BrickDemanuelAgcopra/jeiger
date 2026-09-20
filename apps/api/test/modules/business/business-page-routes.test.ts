/**
 * Route ordering and gating for `PAGE-1`'s controllers (P82 · TASK-082a).
 *
 * Two properties a reviewer cannot hold in their head and a browser only finds
 * at runtime:
 *
 * 1. **A literal route beside a parameterised one is declared first.** Nest
 *    matches in declaration order, so `PUT portfolio/order` declared after
 *    `PUT portfolio/:albumId` would arrive as an `albumId` and fail the uuid
 *    pipe (the P54 rule). Same for `sponsors/order`.
 * 2. **`@Requires` is on what the plan sells and on nothing else.** Taking on
 *    new work is gated; clearing what you already have is not — so a business
 *    whose plan lapsed can still take its own logo, posts and albums down.
 *    Asserted against the shipped metadata rather than against a list somebody
 *    kept up to date.
 */

import { PATH_METADATA } from '@nestjs/common/constants';
import { describe, expect, it } from 'vitest';

import { BusinessPageController } from '../../../src/modules/business/page/business-page.controller.js';
import { REQUIRES_KEY } from '../../../src/modules/entitlement/can/requires.guard.js';
import { GroupBrandingController } from '../../../src/modules/group/sponsors/group-branding.controller.js';

/** The `@Controller`-relative path a handler declares. */
function pathOf(controller: object, handler: string): string {
  const prototype = controller as unknown as Record<string, object>;
  return Reflect.getMetadata(PATH_METADATA, prototype[handler] as object) as string;
}

/** The feature key a handler's `@Requires()` names, or `undefined`. */
function gateOf(controller: object, handler: string): unknown {
  const prototype = controller as unknown as Record<string, object>;
  return Reflect.getMetadata(REQUIRES_KEY, prototype[handler] as object);
}

/** Handlers in declaration order — what Nest registers routes in. */
function handlersOf(controller: { prototype: object }): string[] {
  return Object.getOwnPropertyNames(controller.prototype).filter((name) => name !== 'constructor');
}

describe('route ordering — a literal beside a parameter', () => {
  it('declares `portfolio/order` before `portfolio/:albumId`', () => {
    const handlers = handlersOf(BusinessPageController);
    expect(handlers.indexOf('reorderAlbums')).toBeLessThan(handlers.indexOf('updateAlbum'));
    expect(pathOf(BusinessPageController.prototype, 'reorderAlbums')).toBe('portfolio/order');
    expect(pathOf(BusinessPageController.prototype, 'updateAlbum')).toBe('portfolio/:albumId');
  });

  it('declares `sponsors/order` before `sponsors/:sponsorId`', () => {
    const handlers = handlersOf(GroupBrandingController);
    expect(handlers.indexOf('reorderSponsors')).toBeLessThan(handlers.indexOf('updateSponsor'));
    expect(pathOf(GroupBrandingController.prototype, 'reorderSponsors')).toBe('sponsors/order');
    expect(pathOf(GroupBrandingController.prototype, 'updateSponsor')).toBe('sponsors/:sponsorId');
  });
});

describe('what the plan gates, and what it must never gate', () => {
  it('gates the listing’s branding and its portfolio', () => {
    expect(gateOf(BusinessPageController.prototype, 'setBranding')).toBe('branding');
    expect(gateOf(BusinessPageController.prototype, 'createAlbum')).toBe('portfolio');
    expect(gateOf(BusinessPageController.prototype, 'updateAlbum')).toBe('portfolio');
  });

  it('gates a group’s branding and its sponsors', () => {
    expect(gateOf(GroupBrandingController.prototype, 'setBranding')).toBe('branding');
    expect(gateOf(GroupBrandingController.prototype, 'addSponsor')).toBe('sponsors');
    expect(gateOf(GroupBrandingController.prototype, 'updateSponsor')).toBe('sponsors');
  });

  it('never gates writing a post — §29’s matrix sells no posts tier (q545)', () => {
    for (const handler of ['createPost', 'updatePost', 'publishPost', 'listPosts']) {
      expect(gateOf(BusinessPageController.prototype, handler), handler).toBeUndefined();
    }
  });

  it('never gates clearing what a business already has', () => {
    // A lapsed plan must still let somebody take their own content down — the
    // rule P81b states for reservations, applied to a page.
    for (const handler of ['clearBranding', 'removePost', 'removeAlbum', 'reorderAlbums']) {
      expect(gateOf(BusinessPageController.prototype, handler), handler).toBeUndefined();
    }
    for (const handler of ['clearBranding', 'removeSponsor', 'reorderSponsors', 'listSponsors']) {
      expect(gateOf(GroupBrandingController.prototype, handler), handler).toBeUndefined();
    }
  });
});
