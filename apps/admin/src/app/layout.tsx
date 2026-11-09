/**
 * The root layout — fonts, the skip link and the document shell.
 *
 * ## It reads the nonce, and that decides the app's rendering mode
 *
 * `headers()` is a request API, so calling it here opts the **whole tree** into
 * dynamic rendering. That is deliberate rather than incidental: a nonce-based
 * CSP and a prerendered static shell are mutually exclusive (the shell is built
 * with no request, so its inline bootstrap script would carry no nonce), and
 * nothing in this console is cacheable anyway — every page is a fact about the
 * platform right now, and a stale one would be worse than a slow one.
 *
 * Next parses the CSP header the proxy set and stamps the nonce onto its own
 * script tags automatically, so nothing below passes it to a `<script>`.
 *
 * ## No `next-intl`, and no theme script
 *
 * The consumer app has both. This surface is internal staff tooling: its copy is
 * English because an audit screenshot has to mean one thing (see
 * `next.config.ts`), and it is dark, written as `data-theme="dark"` on `<html>`
 * by the server, rather than carrying a toggle whose stored value is one more
 * piece of per-operator state to explain. Dark is the owner's call for every
 * surface (TASK-117t, ADR-012): the operating system's preference no longer
 * decides the first screen anywhere.
 */

import type { Metadata, Viewport } from 'next';
import { headers } from 'next/headers';
import localFont from 'next/font/local';

import './globals.css';

// Server-side half of the zod JIT switch; `ZodClientConfig` does the client
// half. Separate module instances, so both are needed — see `lib/zod-config.ts`.
import '@/lib/zod-config';

import { ZodClientConfig } from '@/components/zod-client';

/*
 * Served from this origin by `next/font/local`, which is what keeps
 * fonts.gstatic.com out of the CSP and off the critical path. `display: 'swap'`
 * shows fallback text immediately rather than blocking first paint on a face.
 *
 * The files are Google's own latin subsets of the variable faces, committed in
 * `packages/ui/fonts` with their OFL licences (TASK-108g). `next/font/google`
 * fetched them at build time, and Google sometimes answers with
 * `/l/font?kit=…&skey=…` URLs that Turbopack's loader cannot parse ("queries
 * have exactly one entry"), failing whichever build met one, release images
 * included. Latin only, as before: a character outside it (Ł, Cyrillic) is
 * drawn in the fallback face, where `next/font/google` would have fetched
 * another subset.
 *
 * The variable names are the handshake `globals.css` documents: these become
 * `--font-sora` etc., which `:root` maps onto `--jeiger-font-*`, which the
 * preset reads.
 */
const sora = localFont({
  src: '../../../../packages/ui/fonts/sora-latin.woff2',
  display: 'swap',
  variable: '--font-sora',
  weight: '600 700',
});

const manrope = localFont({
  src: '../../../../packages/ui/fonts/manrope-latin.woff2',
  display: 'swap',
  variable: '--font-manrope',
  weight: '400 600',
});

const jetbrainsMono = localFont({
  src: '../../../../packages/ui/fonts/jetbrains-mono-latin.woff2',
  display: 'swap',
  variable: '--font-jetbrains-mono',
  weight: '400 500',
});

export const metadata: Metadata = {
  title: { default: 'JEIGER Admin', template: '%s · JEIGER Admin' },
  description: 'Internal administration for the JEIGER platform.',
  applicationName: 'JEIGER Admin',
  // TASK-231: the J mark (`public/icon.svg`, `favicon.ico`, `apple-icon.png`),
  // drawn from `JEIGER_MARK_PATH` in @jeiger/contracts.
  icons: {
    icon: [
      { url: '/favicon.ico', sizes: '16x16 32x32 48x48' },
      { url: '/icon.svg', type: 'image/svg+xml' },
    ],
    apple: '/apple-icon.png',
  },
  /*
   * Belt and braces with the `X-Robots-Tag` header `lib/security/headers.ts`
   * sets on every response. The header covers redirects and non-HTML responses,
   * which a meta tag cannot; the tag covers a crawler that has the HTML and no
   * headers, which happens more often than it should.
   */
  robots: { index: false, follow: false, nocache: true },
  formatDetection: { telephone: false },
};

/**
 * Every route in this app is a **blocking** route, declared once here.
 *
 * `cacheComponents` wants to prerender a static shell and stream the dynamic
 * parts into it. This layout reads `headers()` for the CSP nonce, so there is
 * no shell to prerender: the nonce has to be in the very first byte of the
 * document, inside `<html>`'s own script tags, and a shell built at build time
 * would carry either no nonce or a stale one.
 *
 * The alternative Next offers — wrapping the dynamic access in `<Suspense>` —
 * cannot apply to a value the document element itself depends on. So this app
 * takes the third option the error message names, and takes it in one place
 * rather than on forty routes: a segment config inherits down the tree. ADR-035
 * records the trade for `apps/web`, and it holds here for the same reason.
 */
export const instant = false;

export const viewport: Viewport = {
  // No `maximum-scale` and no `user-scalable=no`: WCAG 1.4.4 (Resize Text) and
  // pinch-zoom are the same right, and disabling it is the single most common
  // mobile accessibility failure.
  width: 'device-width',
  initialScale: 1,
  // Dark only, matching `data-theme` below (TASK-117t).
  colorScheme: 'dark',
};

export default async function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>): Promise<React.JSX.Element> {
  // Read so the value is provably reaching the render; Next does the stamping.
  await headers();

  return (
    <html
      lang="en"
      dir="ltr"
      className={`${sora.variable} ${manrope.variable} ${jetbrainsMono.variable}`}
      data-scroll-behavior="smooth"
      data-theme="dark"
    >
      <body className="min-h-dvh bg-surface text-foreground antialiased">
        <ZodClientConfig />
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50 focus:rounded-md focus:bg-surface focus:px-4 focus:py-2 focus:text-foreground focus:shadow-lg"
        >
          Skip to content
        </a>
        {children}
      </body>
    </html>
  );
}
