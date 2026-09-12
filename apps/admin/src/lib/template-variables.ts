/**
 * Handlebars placeholders in notification copy (`NOT-1`, feature map §32).
 *
 * Two functions over a template body, shared by the editor and the action that
 * saves it — which is the point of their being here rather than in either. The
 * warning an editor sees on save and the preview it shows above the button must
 * agree about what a variable *is*, and two regular expressions would eventually
 * not.
 *
 * ## Deliberately a scan, not a parser
 *
 * `{{ name }}` and nothing else. Helpers, block expressions (`{{#if x}}`) and
 * dotted paths (`{{user.name}}`) are skipped rather than interpreted, because
 * both uses are advisory: {@link unknownVariables} produces a *warning* and
 * {@link substitutePlaceholders} produces a *preview*. A false positive on
 * `{{#if}}` would be worse than a missed one in both.
 *
 * ## Neither of these is the renderer
 *
 * The real render is Handlebars then MJML, at dispatch, in `notification-worker`
 * — so a channel job carries finished text. Reproducing that here would be a
 * second renderer whose output could disagree with what is actually sent, which
 * is worse than no preview at all.
 */

/** `{{ name }}` — a bare identifier, optionally spaced. Nothing else matches. */
const PLACEHOLDER = /\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}/gu;

/**
 * Placeholders the copy uses that the trigger does not declare.
 *
 * The opposite problem — a trigger that omits a declared variable — is refused
 * by the notification engine before rendering, so a missing `{{code}}` is a
 * refused send rather than an email that says "Your code is .". *This* is what
 * the engine cannot catch: copy referencing a variable nobody supplies renders
 * as nothing at all, and reads as a missing word rather than as a bug.
 *
 * De-duplicated, in first-seen order, so a body that mentions the same unknown
 * three times warns about it once.
 */
export function unknownVariables(source: string, declared: readonly string[]): string[] {
  const seen: string[] = [];

  for (const match of source.matchAll(PLACEHOLDER)) {
    const name = match[1];
    if (name === undefined) continue;
    if (declared.includes(name)) continue;
    if (seen.includes(name)) continue;
    seen.push(name);
  }

  return seen;
}

/**
 * Each declared variable replaced by a visible stand-in, for the preview.
 *
 * Only the *declared* ones: a placeholder the trigger does not supply is left
 * as it is, so the preview shows the reader exactly what would appear on the
 * page — which is the whole point of pairing it with the warning above.
 *
 * The guillemets are deliberate. Braces would leave the preview looking like
 * un-rendered source, and square brackets read as optional.
 */
export function substitutePlaceholders(source: string, declared: readonly string[]): string {
  return source.replaceAll(PLACEHOLDER, (whole, name: string) =>
    declared.includes(name) ? `«${name}»` : whole,
  );
}
