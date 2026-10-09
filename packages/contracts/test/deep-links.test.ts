/**
 * `buildDeepLinks` — PDD §12's two surfaces from one path.
 *
 * These assertions moved here from
 * `apps/api/test/modules/notification/pipeline.test.ts` with the function they
 * describe: P09 wrote it for the notification engine's `deep_link_tpl`, and
 * P23 gave it a second caller in a different module (`HOME-2`'s Share) and a
 * third to come in `apps/web`. A rule about what a public link looks like,
 * applied in three places, is one this package owns — the argument
 * `isProductUrlAllowed` and `featuredSlotMatches` already make.
 *
 * The case worth reading twice is the last one. The *template* is validated
 * when it is stored; this validates the *rendered* result, and the difference
 * is Handlebars — or, for a masonry card, a product id concatenated into a
 * path. Rendering is where a path stops being trusted.
 */

import { describe, expect, it } from 'vitest';

import { InvalidDeepLinkError, buildDeepLinks } from '../src/deep-links.js';

describe('buildDeepLinks', () => {
  it('builds both surfaces from one path', () => {
    expect(buildDeepLinks('/events/42', 'jeiger', 'https://jeiger.com')).toEqual({
      web: 'https://jeiger.com/events/42',
      app: 'jeiger://events/42',
    });
  });

  it('does not double the slash after the scheme', () => {
    // `jeiger:///events/42` is a URL whose authority is empty; the mobile router
    // and the universal-link association file both expect `jeiger://events/42`.
    expect(buildDeepLinks('/events/42', 'jeiger', 'https://jeiger.com').app).not.toContain(':///');
  });

  it('tolerates a trailing slash on the configured origin', () => {
    expect(buildDeepLinks('/x', 'jeiger', 'https://jeiger.com///').web).toBe(
      'https://jeiger.com/x',
    );
  });

  it('refuses a rendered path that escaped the allow-list', () => {
    // The case that matters: the *template* was `/events/{{id}}` and passed
    // validation; the variable is what carried the traversal.
    expect(() => buildDeepLinks('/events/../../admin', 'jeiger', 'https://jeiger.com')).toThrow(
      InvalidDeepLinkError,
    );
    expect(() => buildDeepLinks('//evil.example/', 'jeiger', 'https://jeiger.com')).toThrow(
      InvalidDeepLinkError,
    );
    expect(() => buildDeepLinks('https://evil.example', 'jeiger', 'https://jeiger.com')).toThrow(
      InvalidDeepLinkError,
    );
  });

  it('honours a brand’s own scheme and origin', () => {
    expect(buildDeepLinks('/x', 'acme', 'https://acme.example')).toEqual({
      web: 'https://acme.example/x',
      app: 'acme://x',
    });
  });

  it('builds a masonry card’s Share link', () => {
    // P23's caller, and the reason this function moved. The path is assembled
    // from a product id — a database value, but still concatenated onto two
    // origins, which is exactly the class of input the allow-list is for.
    expect(
      buildDeepLinks(
        '/products/8a010000-0000-4000-8000-000000000001',
        'jeiger',
        'https://jeiger.com',
      ),
    ).toEqual({
      web: 'https://jeiger.com/products/8a010000-0000-4000-8000-000000000001',
      app: 'jeiger://products/8a010000-0000-4000-8000-000000000001',
    });
  });
});
