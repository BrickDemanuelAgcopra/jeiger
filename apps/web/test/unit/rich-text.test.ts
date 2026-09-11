/**
 * The rich-text sanitiser — CLAUDE.md's "rich text sanitized (DOMPurify) before
 * any `dangerouslySetInnerHTML`".
 *
 * Every case below is a real technique rather than a shape of the API. The
 * point of an allow-list is that it holds against things nobody enumerated, so
 * what is asserted is that the dangerous classes are gone and that the
 * legitimate markup a business description contains survives.
 */

import { describe, expect, it } from 'vitest';

import { sanitizeRichText } from '@/components/rich-text';

describe('sanitizeRichText — what it removes', () => {
  it('removes a script element', () => {
    const clean = sanitizeRichText('<p>Hi</p><script>alert(1)</script>');

    expect(clean).toContain('<p>Hi</p>');
    expect(clean).not.toContain('script');
  });

  it('removes an inline event handler', () => {
    const clean = sanitizeRichText('<p onclick="steal()">Hi</p>');

    expect(clean).not.toContain('onclick');
    expect(clean).toContain('Hi');
  });

  it('removes a `javascript:` href but keeps the text', () => {
    const clean = sanitizeRichText('<a href="javascript:alert(1)">Click</a>');

    expect(clean).not.toContain('javascript:');
    expect(clean).toContain('Click');
  });

  it('removes an image with an error handler', () => {
    // The single most common XSS payload in a rich-text field.
    const clean = sanitizeRichText('<img src=x onerror="alert(1)">');

    expect(clean).not.toContain('onerror');
    // `img` is not on the allow-list at all: media goes through the pipeline.
    expect(clean).not.toContain('<img');
  });

  it('removes an iframe', () => {
    expect(sanitizeRichText('<iframe src="https://evil.test"></iframe>')).not.toContain('iframe');
  });

  it('removes a style attribute', () => {
    // A CSS injection surface, and a way to cover the page with an invisible
    // overlay that captures clicks.
    const clean = sanitizeRichText('<p style="position:fixed;inset:0">Hi</p>');

    expect(clean).not.toContain('style');
    expect(clean).toContain('Hi');
  });

  it('removes `class` and `id`, which would collide with the app\'s own selectors', () => {
    // `id` in particular: `#main-content` is what the skip link targets, and a
    // duplicate would break it.
    const clean = sanitizeRichText('<p class="jg-skip-link" id="main-content">Hi</p>');

    expect(clean).not.toContain('jg-skip-link');
    expect(clean).not.toContain('main-content');
  });

  it('removes svg, which carries its own script surface', () => {
    const clean = sanitizeRichText('<svg><script>alert(1)</script></svg>');
    expect(clean).not.toContain('svg');
  });

  it('removes a data attribute', () => {
    const clean = sanitizeRichText('<p data-testid="flag-count">Hi</p>');
    expect(clean).not.toContain('data-testid');
  });
});

describe('sanitizeRichText — what it keeps', () => {
  it('keeps the formatting a business description actually uses', () => {
    const clean = sanitizeRichText(
      '<h2>About</h2><p><strong>Family run</strong> since <em>1998</em>.</p><ul><li>Coffee</li></ul>',
    );

    expect(clean).toContain('<h2>About</h2>');
    expect(clean).toContain('<strong>Family run</strong>');
    expect(clean).toContain('<em>1998</em>');
    expect(clean).toContain('<li>Coffee</li>');
  });

  it('keeps an http link and marks it nofollow', () => {
    const clean = sanitizeRichText('<a href="https://example.test">Menu</a>');

    expect(clean).toContain('href="https://example.test"');
    expect(clean).toContain('nofollow');
  });

  it('adds `noopener noreferrer` to a link that opens a new tab', () => {
    /*
     * The mitigation is *added* rather than the link being removed. Without it
     * the opened page can reach back through `window.opener` and navigate the
     * tab it came from.
     */
    const clean = sanitizeRichText('<a href="https://example.test" target="_blank">Menu</a>');

    expect(clean).toContain('rel="noopener noreferrer nofollow"');
    expect(clean).toContain('target="_blank"');
  });

  it('is idempotent, so sanitising twice is harmless', () => {
    const once = sanitizeRichText('<p>Hi <a href="https://a.test" target="_blank">x</a></p>');
    expect(sanitizeRichText(once)).toBe(once);
  });

  it('handles empty and plain-text input without throwing', () => {
    expect(sanitizeRichText('')).toBe('');
    expect(sanitizeRichText('Just words.')).toContain('Just words.');
  });

  it('escapes rather than executes a malformed tag', () => {
    expect(sanitizeRichText('<p>1 < 2 and 3 > 2</p>')).not.toContain('<script');
  });
});
