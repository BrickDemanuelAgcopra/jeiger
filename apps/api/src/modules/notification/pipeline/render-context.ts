/**
 * The values every template can use without its trigger supplying them.
 *
 * A template that wants to say "Welcome to JEIGER" or link to itself should not
 * force twenty calling modules to pass a site name and build a URL. These are
 * merged *under* the trigger's own variables, so a caller can still override one
 * deliberately — and the merge order is that way round on purpose: a caller
 * shadowing `siteName` is a decision, while an engine value silently replacing a
 * caller's is a bug nobody can see.
 *
 * `subject` is included so an MJML `<mj-title>` can reuse the rendered subject
 * line; it is rendered first and then handed to the body.
 *
 * The three URL values are wrapped in a Handlebars `SafeString`, for the reason
 * `safeValue` gives — a value the engine built and already validated must reach
 * a plain-text body unescaped. Everything the *caller* supplies stays escaped.
 */

import { safeValue } from './renderer.js';
import type { NotificationRecipient } from '../notification.types.js';

export interface EngineValues {
  readonly siteName: string;
  /** `https://jeiger.com/…`; empty string when the template has no deep link. */
  readonly deepLink: string;
  readonly deepLinkApp: string;
  /** The one-click unsubscribe URL, or `''` for a template that carries none. */
  readonly unsubscribeUrl: string;
  readonly displayName: string;
  readonly subject: string;
}

/**
 * Build the merged value bag.
 *
 * `displayName` gets a fallback because it is the one value that appears in
 * almost every greeting and is genuinely optional on a recipient the trigger
 * only knows an email address for. "there" is the neutral English form; a
 * localized greeting is the template's job, not this function's.
 */
export function buildRenderValues(
  variables: Readonly<Record<string, unknown>> | undefined,
  engine: EngineValues,
  recipient: NotificationRecipient,
): Record<string, unknown> {
  return {
    ...engine,
    // The three URLs the engine builds are marked safe: Handlebars would
    // otherwise escape `=` to `&#x3D;`, which survives an `href` because the
    // HTML parser decodes it again but does *not* survive a plain-text SMS, an
    // email's text alternative, or the `List-Unsubscribe` header — all three of
    // which are read from the rendered body. See `safeValue`.
    deepLink: safeValue(engine.deepLink),
    deepLinkApp: safeValue(engine.deepLinkApp),
    unsubscribeUrl: safeValue(engine.unsubscribeUrl),
    displayName: recipient.displayName ?? engine.displayName,
    ...variables,
  };
}

/** The fallback greeting. Exported so a test asserts it rather than hard-coding it. */
export const ANONYMOUS_DISPLAY_NAME = 'there';
