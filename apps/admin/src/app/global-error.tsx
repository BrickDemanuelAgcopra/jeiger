'use client';

/**
 * The last-resort boundary — an error in the **root layout itself**.
 *
 * `error.tsx` renders *inside* the root layout, so it cannot catch a failure in
 * that layout. This one replaces the whole document, which is why it has to
 * render its own `<html>` and `<body>`.
 *
 * ## It uses no fonts and no design tokens
 *
 * If the root layout threw, the font variables were never assigned and a
 * token-based class would resolve to nothing. Everything here is inline styles,
 * on purpose. This is the one file in the app where a literal colour is correct
 * rather than an ADR-012 violation.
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
        <h1 style={{ fontSize: '1.5rem', margin: 0 }}>JEIGER Admin could not start</h1>
        <p style={{ margin: 0 }}>
          The console failed before it could render anything. Reload the page; if it keeps
          happening, the digest below is what identifies it in the logs.
        </p>
        {error.digest === undefined ? null : (
          <p style={{ margin: 0, fontFamily: 'ui-monospace, monospace', fontSize: '0.75rem' }}>
            {error.digest}
          </p>
        )}
      </body>
    </html>
  );
}
