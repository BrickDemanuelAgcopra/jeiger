/**
 * The page the phone plays a listing's video in (TASK-328 · `PAGE-2`).
 *
 * This app carries no video player, and one clip on an upgraded profile does
 * not earn a native dependency — so the clip plays in a WebView, in a page
 * **this app writes**: one `<video>` with the platform's own controls, no
 * script at all (the WebView runs with JavaScript off), and a policy that
 * loads media and images and nothing else. The page has nowhere to navigate
 * and the WebView refuses every navigation.
 *
 * It starts muted: an owner's video has no caption track (PRD §12 q1521), so
 * sound is something the person turns on. It plays at once because the page
 * is only made when somebody pressed Play.
 *
 * Every value written into the page is escaped for an attribute — a test puts
 * a quote and a closing tag in each.
 */

const ATTRIBUTE_ESCAPES: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/** Media and images over the network, the page's own inline style, and nothing else — no script. */
export const PAGE_POLICY =
  "default-src 'none'; media-src https: http:; img-src https: http:; style-src 'unsafe-inline'";

/** `value`, safe inside a double-quoted HTML attribute. */
export function attributeEscaped(value: string): string {
  return value.replace(/[&<>"']/gu, (character) => ATTRIBUTE_ESCAPES[character] ?? '');
}

export interface VideoPageInput {
  readonly url: string;
  readonly posterUrl: string | null;
  /** The video's accessible name; it has no caption of its own. */
  readonly label: string;
  /** The theme's colour behind the frame, so the page is not a white flash. */
  readonly background: string;
}

export function videoPageHtml(input: VideoPageInput): string {
  const background = attributeEscaped(input.background);
  const poster = input.posterUrl === null ? '' : ` poster="${attributeEscaped(input.posterUrl)}"`;
  return [
    '<!doctype html>',
    '<html>',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<meta http-equiv="Content-Security-Policy" content="${PAGE_POLICY}">`,
    '</head>',
    `<body style="margin:0;height:100vh;background:${background}">`,
    `<video controls muted autoplay playsinline preload="metadata"${poster} aria-label="${attributeEscaped(input.label)}" style="width:100%;height:100%;object-fit:contain;background:${background}">`,
    `<source src="${attributeEscaped(input.url)}" type="video/mp4">`,
    '</video>',
    '</body>',
    '</html>',
  ].join('\n');
}

/** The only address the player's WebView may load: its own page. */
export function videoPageMayLoad(url: string): boolean {
  return url === 'about:blank';
}
