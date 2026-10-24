/**
 * Sets `data-theme` before first paint.
 *
 * ## Why this has to be an inline, blocking script
 *
 * The preset resolves the palette from `prefers-color-scheme` *and* from an
 * explicit `data-theme` attribute (`:root:not([data-theme='dark'])`). A stored
 * preference that only arrived after hydration would mean a visitor who chose
 * dark sees a white page flash first — the "flash of incorrect theme", and the
 * one problem that genuinely cannot be solved from a React effect, because by
 * the time an effect runs the browser has already painted.
 *
 * So it runs synchronously in `<body>`, before anything below it renders.
 *
 * ## Dark unless somebody chose light (TASK-117s, ADR-012)
 *
 * The design system is dark-first. With no stored choice the script writes
 * `data-theme="dark"` itself, so an OS light preference no longer turns a
 * first visit light; a stored `light` and the header's toggle still win.
 * The stored choice is read in its own `try` and the attribute is written
 * outside it, so storage that refuses the read (blocked site data, some
 * private modes) still gets `dark` rather than no `data-theme` at all.
 *
 * ## It is the only inline script in the app, and it carries the nonce
 *
 * Next stamps its own scripts automatically from the CSP header, but this one
 * is written by hand, so the nonce is passed explicitly. With
 * `script-src 'strict-dynamic' 'nonce-…'` a script without one does not run —
 * which under Report-Only means a violation report rather than an outage, and
 * is exactly the kind of thing the report-only rollout exists to catch.
 *
 * `dangerouslySetInnerHTML` is unavoidable for an inline script and is safe
 * here for the reason the rule exists to check: the content is a **frozen
 * string literal** with no interpolation of anything a user can influence.
 *
 * ## It also hands the nonce to the one library that injects `<style>`
 *
 * Radix's dialogs lock scrolling through `react-remove-scroll`, whose
 * `react-style-singleton` appends a `<style>` element when a dialog opens —
 * nonced only if it finds `__webpack_nonce__`. Without one every opened dialog
 * reported a `style-src-elem` violation (TASK-104b's call screen found it; the
 * CSP spec walks signed-out pages and never opened one). The script reads its
 * **own** nonce (`document.currentScript.nonce` — the IDL property a page's
 * scripts may read, though the attribute is hidden) and leaves it where the
 * library looks, so the literal stays frozen: nothing from the request is
 * written into it.
 */

/** No template literal, no concatenation, nothing from a request. */
const THEME_SCRIPT = `(function(){try{var s=document.currentScript;if(s&&s.nonce){window.__webpack_nonce__=s.nonce}}catch(e){}var t=null;try{t=localStorage.getItem('jg-theme')}catch(e){}document.documentElement.setAttribute('data-theme',t==='light'?'light':'dark')})();`;

export function ThemeScript({ nonce }: { readonly nonce?: string | undefined }): React.JSX.Element {
  return (
    <script
      nonce={nonce}
      // eslint-disable-next-line react/no-danger -- see the header: a frozen
      // literal with no interpolation, and the only way to run before paint.
      dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }}
    />
  );
}
