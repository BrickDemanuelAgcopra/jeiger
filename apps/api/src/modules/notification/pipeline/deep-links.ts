/**
 * PDD §12's last line: "deep links follow `jeiger://` (mobile) and
 * `https://jeiger.app/…` (web) with universal-link association; the Play button
 * and invitation forms resolve to the correct surface".
 *
 * Both surfaces are built from one stored path, so a template cannot pick a
 * platform by accident and an operator running a white-label brand (`MON-4`)
 * changes the origins in `config` rather than in 52 templates.
 *
 * **The path is validated twice.** `DeepLinkTemplateSchema` checks the *stored*
 * template against an allow-list; these functions check the *rendered* result
 * against the same one. The two are not redundant, because Handlebars runs in
 * between: a template of `/events/{{eventId}}` is harmless, and the same
 * template with `eventId = '../../admin'` is not. Rendering is where a path
 * stops being trusted.
 */

import { DeepLinkTemplateSchema } from '@jeiger/contracts';

export interface DeepLinks {
  /** `https://jeiger.app/…`, for an email or the web app. */
  readonly web: string;
  /** `jeiger://…`, the same destination on mobile. */
  readonly app: string;
}

/**
 * Thrown when a *rendered* path fails the allow-list.
 *
 * A hard failure rather than a dropped link: a path that escaped its allow-list
 * means a variable carried something it should not, and quietly sending the
 * message without the link would hide that.
 */
export class InvalidDeepLinkError extends Error {
  constructor(readonly path: string) {
    super(`Rendered deep-link path is not a safe path: ${JSON.stringify(path)}`);
    this.name = 'InvalidDeepLinkError';
  }
}

/**
 * Build both surfaces from one rendered path.
 *
 * @param path the rendered `deep_link_tpl`, e.g. `/events/3f25…`.
 * @param scheme `notification.deep_link_scheme`, e.g. `jeiger`.
 * @param webBaseUrl `notification.web_base_url`, e.g. `https://jeiger.app`.
 */
export function buildDeepLinks(path: string, scheme: string, webBaseUrl: string): DeepLinks {
  const parsed = DeepLinkTemplateSchema.safeParse(path);
  if (!parsed.success) throw new InvalidDeepLinkError(path);

  const safePath = parsed.data;
  return {
    web: `${webBaseUrl.replace(/\/+$/u, '')}${safePath}`,
    // `jeiger://events/1`, not `jeiger:///events/1`: the leading slash of the
    // path becomes the `//` separator's own, which is what the mobile router
    // and the universal-link association file both expect.
    app: `${scheme}://${safePath.replace(/^\//u, '')}`,
  };
}
