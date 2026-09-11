'use client';

/**
 * The last-resort boundary — an error in the **root layout itself**.
 *
 * `error.tsx` renders *inside* the root layout, so it cannot catch a failure in
 * that layout. This one replaces the whole document, which is why it has to
 * render its own `<html>` and `<body>`.
 *
 * ## It uses no translations, no fonts and no design tokens
 *
 * If the root layout threw, `NextIntlClientProvider` never mounted and the
 * font variables were never assigned — so `useTranslations` would throw a
 * second time inside the boundary meant to catch the first, and a token-based
 * class would resolve to nothing. Everything here is hard-coded English and
 * inline styles, on purpose. This is the one file in the app where a literal
 * colour is correct rather than an ADR-012 violation.
 */

export default function GlobalError({
  error,
}: {
  readonly error: Error & { digest?: string };
}): React.JSX.Element {
  return (
    <html lang="en">
      <body
        style={{
          margin: 0,
          minHeight: '100dvh',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'flex-start',
          gap: '1rem',
          padding: '4rem 1.5rem',
          fontFamily: 'system-ui, -apple-system, "Helvetica Neue", Arial, sans-serif',
        }}
      >
        <h1 style={{ fontSize: '1.5rem', margin: 0 }}>Something went wrong</h1>
        <p style={{ margin: 0 }}>
          JEIGER could not load this page. Please refresh, or try again in a moment.
        </p>
        {error.digest === undefined ? null : (
          <p style={{ fontFamily: 'ui-monospace, monospace', fontSize: '0.75rem', margin: 0 }}>
            {error.digest}
          </p>
        )}
        {/* A plain link, not a router navigation: whatever broke may be the
            router. A full page load is the one recovery that always works. */}
        <a href="/" style={{ textDecoration: 'underline' }}>
          Go to the home page
        </a>
      </body>
    </html>
  );
}
