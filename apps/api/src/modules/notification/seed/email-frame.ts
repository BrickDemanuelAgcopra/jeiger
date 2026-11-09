/**
 * The one MJML frame every seeded email is drawn in (owner, 2026-11-09).
 *
 * Before this, twenty-one copy files each carried their own copy of a plain
 * white frame, so the brand lived in twenty-one places and had drifted (two
 * greys, two page colours, a header on some and not others). Copy files now
 * hand this function their card body and their footer sentence; the look is
 * decided here once.
 *
 * ## The look
 *
 * Dark first, as every JEIGER surface is (owner palette pick, 2026-10-21): the
 * regolith neutrals, the J icon beside the wordmark, an ember → UV accent strip
 * (the logo's gradient, `JEIGER_BRAND_GRADIENT.dark`) and an ember pill
 * button. The hex values are the palette's oklch steps converted once, because
 * no email client reads oklch; the step each one comes from is named beside it.
 *
 * Two email-client facts shaped it:
 *
 *  - **The icon is a PNG on the public site, never SVG or a data URI.** Gmail
 *    strips both. `icon-192.png` is served unguarded by the consumer web app.
 *  - **The page declares `color-scheme: dark`.** A dark email that says so is
 *    left alone by Apple Mail and Outlook.com; one that does not can be
 *    "corrected" into dark text on a dark card.
 *
 * Contrast (WCAG 2.1 AA): body text regolith-900 on regolith-100 is 17:1, the
 * muted and footer grey regolith-600 is 7:1, and the button's ink regolith-100
 * on ember-500 is 7:1.
 */

/** The palette steps the frame uses, as hex (see the header). */
export const EMAIL_COLORS = {
  /** regolith-50: the page behind the card. */
  page: '#0c0604',
  /** regolith-100: the card. */
  card: '#150e0a',
  /** regolith-200: the well a one-time or gift code sits in. */
  well: '#211814',
  /** regolith-300: the card's hairline and dividers. */
  rim: '#332924',
  /** regolith-900: body text. */
  text: '#faf6f3',
  /** regolith-600: secondary text and the footer. */
  muted: '#a59c98',
  /** ember-300: the wordmark. */
  wordmark: '#ffa87b',
  /** ember-400: links. */
  link: '#ff8850',
  /** ember-500: the button. */
  action: '#fb6c2b',
  /** uv-400: the cool end of the accent strip. */
  uv: '#b29cff',
} as const;

/** The J icon, from the consumer web app's public folder (TASK-231). */
export const EMAIL_ICON_URL = 'https://jeiger.com/icon-192.png';

/** What most account-holder emails say at the bottom. */
export const ACCOUNT_FOOTER =
  'You are receiving this because you have a {{siteName}} account. {{#if unsubscribeUrl}}<a href="{{unsubscribeUrl}}">Unsubscribe</a>{{/if}}';

const C = EMAIL_COLORS;

/** The ember → UV strip at the top of the card: three cells, the logo's three stops. */
const ACCENT_STRIP = `        <mj-text padding="0 0 24px 0" line-height="4px" font-size="0px">
          <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse"><tr>
            <td width="24" height="4" style="width:24px;height:4px;font-size:0;line-height:0;background:${C.wordmark}">&nbsp;</td>
            <td width="24" height="4" style="width:24px;height:4px;font-size:0;line-height:0;background:${C.link}">&nbsp;</td>
            <td width="24" height="4" style="width:24px;height:4px;font-size:0;line-height:0;background:${C.uv}">&nbsp;</td>
          </tr></table>
        </mj-text>`;

/**
 * A whole email: the frame around `inner`.
 *
 * @param inner the card's MJML: `mj-text`, `mj-button`, `mj-image`,
 *   `mj-table`, `mj-divider` and Handlebars around them. Buttons and text take
 *   the frame's defaults, so copy should not set colours; `mj-class="muted"`
 *   is the secondary-text style.
 * @param footer one sentence of HTML (an unsubscribe link, a "why you got
 *   this"), Handlebars allowed.
 */
export function emailFrame(inner: string, footer: string = ACCOUNT_FOOTER): string {
  return `<mjml>
  <mj-head>
    <mj-title>{{subject}}</mj-title>
    <mj-raw>
      <meta name="color-scheme" content="dark" />
      <meta name="supported-color-schemes" content="dark" />
    </mj-raw>
    <mj-attributes>
      <mj-all font-family="'Segoe UI', Roboto, 'Helvetica Neue', Helvetica, Arial, sans-serif" />
      <mj-text font-size="16px" line-height="26px" color="${C.text}" padding="0 0 16px 0" />
      <mj-button background-color="${C.action}" color="${C.card}" font-size="15px" font-weight="700" border-radius="999px" inner-padding="14px 30px" align="left" padding="12px 0 8px 0" />
      <mj-image padding="0 0 16px 0" />
      <mj-table color="${C.text}" font-size="15px" line-height="24px" padding="0 0 16px 0" />
      <mj-divider border-color="${C.rim}" border-width="1px" padding="8px 0 24px 0" />
      <mj-class name="muted" color="${C.muted}" font-size="14px" line-height="22px" />
      <mj-class name="code" align="center" font-family="ui-monospace, 'SF Mono', Menlo, Consolas, monospace" font-size="30px" line-height="38px" font-weight="700" letter-spacing="6px" color="${C.wordmark}" container-background-color="${C.well}" padding="18px 12px" />
    </mj-attributes>
    <mj-style>
      :root { color-scheme: dark; supported-color-schemes: dark; }
      a { color: ${C.link}; }
      .jg-foot a { color: ${C.muted}; text-decoration: underline; }
    </mj-style>
  </mj-head>
  <mj-body background-color="${C.page}" width="600px">
    <mj-section padding="40px 16px 20px 16px">
      <mj-group>
        <mj-column width="12%" vertical-align="middle">
          <mj-image src="${EMAIL_ICON_URL}" alt="" width="44px" height="44px" border-radius="12px" align="left" padding="0" />
        </mj-column>
        <mj-column width="88%" vertical-align="middle">
          <mj-text font-size="20px" line-height="28px" font-weight="800" letter-spacing="4px" color="${C.wordmark}" padding="0">{{siteName}}</mj-text>
        </mj-column>
      </mj-group>
    </mj-section>
    <mj-wrapper padding="0 12px">
      <mj-section background-color="${C.card}" border="1px solid ${C.rim}" border-radius="20px" padding="32px 28px 24px 28px">
        <mj-column>
${ACCENT_STRIP}
${inner}
        </mj-column>
      </mj-section>
    </mj-wrapper>
    <mj-section padding="24px 24px 48px 24px">
      <mj-column>
        <mj-text css-class="jg-foot" align="center" font-size="12px" line-height="19px" color="${C.muted}" padding="0">${footer}</mj-text>
      </mj-column>
    </mj-section>
  </mj-body>
</mjml>`;
}
