/**
 * Steps 5 and 6 of PDD §12: localization and render.
 *
 * Handlebars for every channel, then MJML for an email body whose root is
 * `<mjml>` — the order the P09 prompt asks for ("render (Handlebars/MJML for
 * email)") and the order that works. Handlebars first means a `{{#if}}` can wrap
 * an `<mj-section>` and a value is HTML-escaped *before* MJML lays it out; MJML
 * first would produce a 4 KB table whose `{{…}}` survived but whose conditionals
 * could not span the tags they need to.
 *
 * **A template body is administrator-supplied input.** Three things follow, and
 * all three are the reason this file exists rather than a `Handlebars.compile`
 * at the call site:
 *
 *  1. **Its own Handlebars environment.** `Handlebars.create()` gives a registry
 *     that is not the global one, so a helper registered anywhere else in the
 *     process — by a dependency, in a test — is not reachable from a template.
 *     `knownHelpersOnly` then means the only helpers that exist are the four
 *     built-in block helpers.
 *  2. **No prototype access.** Handlebars 4.7 defaults
 *     `allowProtoPropertiesByDefault` and `allowProtoMethodsByDefault` to false;
 *     they are set explicitly here because a default that protects you is worth
 *     stating when the input is untrusted.
 *  3. **MJML is validated and its includes are off.** `mj-include` reads the
 *     filesystem, and a template is not a file — `ignoreIncludes` is what makes
 *     an administrator unable to paste one that reads `/etc/passwd` into an
 *     email.
 *
 * Compilation is cached by `(key, channel, locale, version)`. The version is
 * what makes that safe: an edit bumps it, so the next render compiles the new
 * body rather than serving the old one until a pod restarts.
 */

import Handlebars from 'handlebars';
import mjml2html from 'mjml';

import { TEMPLATE_CACHE_SIZE } from '../notification.constants.js';

/** An isolated environment. See the header for why it is not the global one. */
const environment = Handlebars.create();

const COMPILE_OPTIONS: CompileOptions = {
  // A missing variable is an error, not an empty string: "Your code is ." is
  // the failure mode this whole module is trying not to have.
  strict: true,
  knownHelpersOnly: true,
  assumeObjects: false,
};

const RUNTIME_OPTIONS: RuntimeOptions = {
  allowProtoPropertiesByDefault: false,
  allowProtoMethodsByDefault: false,
};

/** Thrown when a template does not compile, or a value it needs is absent. */
export class TemplateRenderError extends Error {
  constructor(
    readonly templateId: string,
    cause: unknown,
  ) {
    super(
      `Could not render template ${templateId}: ${cause instanceof Error ? cause.message : String(cause)}`,
    );
    this.name = 'TemplateRenderError';
    this.cause = cause;
  }
}

/** Thrown when MJML refuses the rendered body. */
export class MjmlCompileError extends Error {
  constructor(
    readonly templateId: string,
    readonly issues: readonly string[],
  ) {
    super(`MJML rejected template ${templateId}: ${issues.join('; ')}`);
    this.name = 'MjmlCompileError';
  }
}

/**
 * A tiny insertion-ordered LRU.
 *
 * A `Map` plus a delete-and-reinsert on hit, which is the whole of LRU when the
 * capacity is two hundred. A dependency for this would be a dependency to
 * maintain, and a `Map` that only grew would leak one entry per template edit.
 */
class CompiledCache {
  private readonly entries = new Map<string, HandlebarsTemplateDelegate>();

  get(id: string): HandlebarsTemplateDelegate | undefined {
    const hit = this.entries.get(id);
    if (hit === undefined) return undefined;
    this.entries.delete(id);
    this.entries.set(id, hit);
    return hit;
  }

  set(id: string, value: HandlebarsTemplateDelegate): void {
    this.entries.delete(id);
    this.entries.set(id, value);
    if (this.entries.size > TEMPLATE_CACHE_SIZE) {
      const oldest = this.entries.keys().next();
      if (!oldest.done) this.entries.delete(oldest.value);
    }
  }

  /** Test seam and an operational escape hatch; never called on the hot path. */
  clear(): void {
    this.entries.clear();
  }

  get size(): number {
    return this.entries.size;
  }
}

const cache = new CompiledCache();

/** Drops every compiled template. Exported for tests and for a hot reload. */
export function clearTemplateCache(): void {
  cache.clear();
}

/** How many compiled templates are held. Exported for the cache's own test. */
export function templateCacheSize(): number {
  return cache.size;
}

/**
 * Compile and apply one Handlebars template.
 *
 * @param templateId cache key *and* the identity in any error — it is
 * `<key>:<channel>:<locale>:v<version>`, so a failure names the exact row.
 */
export function renderHandlebars(
  templateId: string,
  source: string,
  values: Readonly<Record<string, unknown>>,
): string {
  try {
    let compiled = cache.get(templateId);
    if (compiled === undefined) {
      compiled = environment.compile(source, COMPILE_OPTIONS);
      cache.set(templateId, compiled);
    }
    return compiled(values, RUNTIME_OPTIONS);
  } catch (error) {
    throw new TemplateRenderError(templateId, error);
  }
}

/**
 * Mark a value as already safe to interpolate without escaping.
 *
 * Used for exactly one thing: the URLs the *engine* builds — the two deep-link
 * surfaces and the unsubscribe link. Handlebars escapes `=` to `&#x3D;` and `&`
 * to `&amp;`, which is right for a name and wrong for a URL: it survives in an
 * `href` because the HTML parser decodes it again, but it does not survive in a
 * plain-text SMS, in an email's text alternative, or in the `List-Unsubscribe`
 * header, which is read from the rendered body.
 *
 * Safe because these values are not user input: a deep link has already passed
 * `DeepLinkTemplateSchema`'s allow-list, and an unsubscribe URL is a configured
 * origin plus a base64url token. A *template author's* text is never wrapped.
 */
export function safeValue(value: string): Handlebars.SafeString {
  return new environment.SafeString(value);
}

/** Whether a rendered email body should go through MJML. */
export function looksLikeMjml(body: string): boolean {
  return /^\s*<mjml[\s>]/iu.test(body);
}

/**
 * Compile MJML to email-client HTML.
 *
 * `validationLevel: 'soft'` with the errors checked here, rather than `strict`.
 * The two reject the same documents; the difference is that `strict` throws a
 * `ValidationError` whose message carries whatever `filePath` was set to, while
 * `soft` hands back a list. Checking it ourselves means every failure leaves by
 * one door — `MjmlCompileError`, naming the template row — instead of two, and a
 * body that is not XML at all (which `mjml` throws a bare `Error` for at either
 * level) is wrapped the same way.
 *
 * `filePath` is left at its default. It exists only to resolve `mj-include`,
 * which `ignoreIncludes` switches off — a template is a database row, there is
 * no directory for one to resolve against, and allowing it would let an
 * administrator read the container's filesystem into an email. It cannot be set
 * to the template id instead: MJML checks that the path exists on disk and
 * rejects the document when it does not. The template id reaches the error
 * through `MjmlCompileError`, which is where a reader needs it.
 *
 * `mjml2html` is async in MJML 5.
 */
export async function renderMjml(templateId: string, body: string): Promise<string> {
  let result: Awaited<ReturnType<typeof mjml2html>>;
  try {
    result = await mjml2html(body, {
      validationLevel: 'soft',
      keepComments: false,
      ignoreIncludes: true,
    });
  } catch (error) {
    throw new MjmlCompileError(templateId, [
      error instanceof Error ? error.message : String(error),
    ]);
  }

  if (result.errors.length > 0) {
    throw new MjmlCompileError(
      templateId,
      result.errors.map((issue) => issue.formattedMessage),
    );
  }
  return result.html;
}

export interface RenderedBody {
  /** What the channel adapter sends. HTML for a compiled MJML email. */
  readonly body: string;
  /** True when MJML produced the body, so the adapter knows to send HTML. */
  readonly isHtml: boolean;
}

/** Handlebars, then MJML when the result is MJML. */
export async function renderBody(
  templateId: string,
  source: string,
  values: Readonly<Record<string, unknown>>,
  channel: string,
): Promise<RenderedBody> {
  const rendered = renderHandlebars(templateId, source, values);
  if (channel !== 'email' || !looksLikeMjml(rendered)) {
    return { body: rendered, isHtml: false };
  }
  return { body: await renderMjml(templateId, rendered), isHtml: true };
}

/**
 * A plain-text alternative for an HTML email.
 *
 * Every email carries one: a `text/html`-only message scores worse with spam
 * filters, and a screen reader or a text client gets nothing. Deliberately
 * crude — it strips tags and collapses whitespace — because the honest
 * alternative is an SMS-length summary and the template already has a subject
 * for that.
 */
export function htmlToPlainText(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/giu, '')
    .replace(/<head[\s\S]*?<\/head>/giu, '')
    .replace(/<br\s*\/?>/giu, '\n')
    .replace(/<\/(p|div|tr|h[1-6])>/giu, '\n')
    .replace(/<[^>]+>/gu, '')
    .replace(/&nbsp;/gu, ' ')
    .replace(/&amp;/gu, '&')
    .replace(/&lt;/gu, '<')
    .replace(/&gt;/gu, '>')
    .replace(/&quot;/gu, '"')
    .replace(/&#x([0-9a-f]+);/giu, (_match, code: string) =>
      String.fromCodePoint(parseInt(code, 16)),
    )
    .replace(/&#(\d+);/gu, (_match, code: string) => String.fromCodePoint(Number(code)))
    .replace(/[ \t]+/gu, ' ')
    .replace(/\n\s*\n\s*\n+/gu, '\n\n')
    .trim();
}
