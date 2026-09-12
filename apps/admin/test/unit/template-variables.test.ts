/**
 * Handlebars placeholders, as the editor warns about them (`NOT-1`).
 *
 * These two functions are the reason a template editor is usable at all: the
 * engine refuses a trigger that omits a *declared* variable, so that failure is
 * loud. The one it cannot catch is copy that references a variable nobody
 * supplies — which renders as nothing and reads as a missing word. Everything
 * below is about that asymmetry.
 */

import { describe, expect, it } from 'vitest';

import { substitutePlaceholders, unknownVariables } from '../../src/lib/template-variables';

describe('unknownVariables', () => {
  it('finds a placeholder the trigger does not declare', () => {
    expect(unknownVariables('Hi {{displayName}}, code {{code}}.', ['displayName'])).toEqual([
      'code',
    ]);
  });

  it('says nothing when every placeholder is declared', () => {
    expect(unknownVariables('Hi {{displayName}}.', ['displayName', 'code'])).toEqual([]);
  });

  it('reports a repeated unknown once', () => {
    // Three warnings about one typo is a warning somebody learns to skim past.
    expect(unknownVariables('{{x}} {{x}} {{x}}', [])).toEqual(['x']);
  });

  it('keeps first-seen order, so the message reads in the order of the copy', () => {
    expect(unknownVariables('{{b}} then {{a}}', [])).toEqual(['b', 'a']);
  });

  it('tolerates whitespace inside the braces', () => {
    expect(unknownVariables('{{  spaced  }}', [])).toEqual(['spaced']);
  });

  it('ignores a block helper rather than reporting it as a variable', () => {
    /*
     * `{{#if x}}` is a block expression, not a placeholder. Warning about it
     * would be a false positive on valid copy — and this is advisory output, so
     * a false positive is worse than a miss.
     */
    expect(unknownVariables('{{#if premium}}Thanks{{/if}}', [])).toEqual([]);
  });

  it('ignores a dotted path, which this deliberately does not parse', () => {
    // Stated as a limitation rather than left to be discovered: the scan is a
    // scan, and `{{user.name}}` is outside it.
    expect(unknownVariables('{{user.name}}', [])).toEqual([]);
  });

  it('does not treat a single brace as a placeholder', () => {
    expect(unknownVariables('{notAHandlebar}', [])).toEqual([]);
  });
});

describe('substitutePlaceholders', () => {
  it('fills in a declared variable with a visible stand-in', () => {
    expect(substitutePlaceholders('Hi {{displayName}}.', ['displayName'])).toBe(
      'Hi «displayName».',
    );
  });

  it('leaves an undeclared placeholder exactly as it is', () => {
    /*
     * The preview has to show what the reader would actually see, and what they
     * would see for an unsupplied variable is the raw text going out empty. A
     * preview that filled it in would hide the mistake the warning is about.
     */
    expect(substitutePlaceholders('Code {{code}}.', ['displayName'])).toBe('Code {{code}}.');
  });

  it('replaces every occurrence, not only the first', () => {
    expect(substitutePlaceholders('{{a}} and {{a}}', ['a'])).toBe('«a» and «a»');
  });

  it('leaves copy with no placeholders untouched', () => {
    expect(substitutePlaceholders('Nothing to fill in.', ['a'])).toBe('Nothing to fill in.');
  });

  it('is stable across calls, so the same body previews the same way twice', () => {
    // The regular expression is module-level and global; a shared `lastIndex`
    // would make the second call skip the first match. `replaceAll` and
    // `matchAll` both reset it, and this is the test that keeps that true.
    const source = '{{a}} {{b}}';
    expect(substitutePlaceholders(source, ['a', 'b'])).toBe(
      substitutePlaceholders(source, ['a', 'b']),
    );
    expect(unknownVariables(source, [])).toEqual(unknownVariables(source, []));
  });
});
