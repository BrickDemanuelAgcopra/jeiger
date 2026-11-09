/**
 * The root layout — fonts, locale, the skip link and the document shell.
 *
 * ## It reads the nonce, and that decides the app's rendering mode
 *
 * `headers()` is a request API, so calling it here opts the **whole tree** into
 * dynamic rendering. That is deliberate rather than incidental: a nonce-based
 * CSP and a prerendered static shell are mutually exclusive (the shell is built
 * with no request, so its inline bootstrap script would carry no nonce), and
 * this app is authenticated and personalised anyway. `"use cache"` earns its
 * place on the *data* inside these renders — `lib/server/cached.ts` — rather
 * than on page shells. ADR-035.
 *
 * Next parses the CSP header the proxy set and stamps the nonce onto its own
 * script tags automatically, so nothing below passes it to a `<script>`. It is
 * read here so that `<html>` can carry it for any inline style the app adds
 * later, and so the value is provably reaching the render.
 *
 * ## `suppressHydrationWarning` on `<html>` and nowhere else
 *
 * The theme class is written by a tiny inline script before paint (so a dark
 * theme does not flash white), which means the server and client markup differ
 * on that one attribute by design. Scoping the suppression to the element that
 * actually differs keeps it from hiding a real hydration bug anywhere else.
 */

import type { Metadata, Viewport } from 'next';
import { headers } from 'next/headers';
import localFont from 'next/font/local';
import { NextIntlClientProvider } from 'next-intl';
import { getLocale } from 'next-intl/server';

import './globals.css';

// Server-side half of the zod JIT switch; `CanProvider` does the client half.
// Separate module instances, so both are needed. See `lib/zod-config.ts`.
import '@/lib/zod-config';

import { SkipLink } from '@/components/a11y/skip-link';
import { ThemeScript } from '@/components/theme-script';
import { brandAssetSrc, brandThemeStyle } from '@/lib/brand-view';
import { storefront } from '@/lib/server/brand';
import { publicEnv } from '@/lib/server/env';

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
  weight: '600 800',
});

const manrope = localFont({
  src: '../../../../packages/ui/fonts/manrope-latin.woff2',
  display: 'swap',
  variable: '--font-manrope',
  weight: '400 700',
});

const jetbrainsMono = localFont({
  src: '../../../../packages/ui/fonts/jetbrains-mono-latin.woff2',
  display: 'swap',
  variable: '--font-jetbrains-mono',
  weight: '400 500',
});

/*
 * TASK-172 · `EVT-15`: the Invitation Style's own faces (OFL, latin, vendored
 * in `packages/ui/fonts` beside their licences; PRD §12 q1272). Not preloaded:
 * a page fetches one only when an event's style asks for it.
 */
const playfair = localFont({
  src: '../../../../packages/ui/fonts/playfair-display-latin.woff2',
  display: 'swap',
  variable: '--font-playfair',
  weight: '400 900',
  preload: false,
});

const fredoka = localFont({
  src: '../../../../packages/ui/fonts/fredoka-latin.woff2',
  display: 'swap',
  variable: '--font-fredoka',
  weight: '300 700',
  preload: false,
});

const pacifico = localFont({
  src: '../../../../packages/ui/fonts/pacifico-latin.woff2',
  display: 'swap',
  variable: '--font-pacifico',
  weight: '400',
  preload: false,
});

/**
 * The title, application name and icon are the **storefront's** (TASK-107g):
 * `site.name` and `site.favicon_url` as `GET /brand` answered for this
 * request's host — a white-label brand's on its own domain, the core's (the
 * catalogue's `JEIGER` unless an administrator renamed it) everywhere else.
 */
export async function generateMetadata(): Promise<Metadata> {
  const shop = await storefront();
  const name = shop.siteName;
  const favicon = brandAssetSrc(shop.faviconUrl, publicEnv().cdnUrl);
  const siteUrl = process.env['NEXT_PUBLIC_SITE_URL'];

  return {
    // Resolves every relative `openGraph.images` against the deployment's own
    // origin instead of `localhost`, which is what a share card needs.
    ...(siteUrl === undefined ? {} : { metadataBase: new URL(siteUrl) }),
    title: { default: name, template: `%s · ${name}` },
    description:
      'Local business discovery, group events and dating, with the products that bring people together.',
    applicationName: name,
    // A brand's own favicon, else the J mark (TASK-231, `public/icon.svg`).
    icons:
      favicon === null
        ? {
            icon: [
              { url: '/favicon.ico', sizes: '16x16 32x32 48x48' },
              { url: '/icon.svg', type: 'image/svg+xml' },
            ],
            apple: '/apple-icon.png',
          }
        : { icon: favicon },
    // The invitation and Play deep links are `jeiger://` and
    // `https://jeiger.com/…`; the app-link files live at `/.well-known`.
    appleWebApp: { capable: true, title: name },
    formatDetection: { telephone: false },
    robots: { index: true, follow: true },
  };
}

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
 * rather than on twenty routes: a segment config inherits down the tree.
 *
 * The cost is that no route is prefetched as a static shell. `"use cache"`
 * still caches the *data* inside these renders (`lib/server/cached.ts`), which
 * is where the saving actually is for an app whose every page is personalised.
 * ADR-035 records the trade and the `experimental.sri` alternative.
 */
export const instant = false;

export const viewport: Viewport = {
  // No `maximum-scale` and no `user-scalable=no`: WCAG 1.4.4 (Resize Text) and
  // pinch-zoom are the same right, and disabling it is the single most common
  // mobile accessibility failure.
  width: 'device-width',
  initialScale: 1,
  colorScheme: 'light dark',
};

export default async function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>): Promise<React.JSX.Element> {
  const [headerList, locale, shop] = await Promise.all([headers(), getLocale(), storefront()]);
  const nonce = headerList.get('x-nonce') ?? undefined;

  return (
    <html
      lang={locale}
      dir="ltr"
      suppressHydrationWarning
      className={`${sora.variable} ${manrope.variable} ${jetbrainsMono.variable} ${playfair.variable} ${fredoka.variable} ${pacifico.variable}`}
      // `data-scroll-behavior` rather than a CSS rule: Next 16 stopped applying
      // `scroll-behavior: smooth` automatically, and this is the documented
      // opt-in. The reduced-motion query in `globals.css` still overrides it.
      data-scroll-behavior="smooth"
      // TASK-107g: the storefront's colours as the `--jeiger-*` override layer
      // the design tokens read first (`tailwind-preset.ts`). A style attribute,
      // not a `<style>` block: `style-src-attr` admits it, and the values are
      // already held to `#rrggbb` under `[a-z0-9-]+` names (`brandThemeStyle`).
      // On `<html>`, outside the theme blocks, so it survives a light/dark flip.
      style={brandThemeStyle(shop.colors)}
      data-brand={shop.brand?.slug}
    >
      <body className="min-h-dvh bg-canvas bg-(image:--gradient-uv-glow) bg-no-repeat text-foreground antialiased">
        <ThemeScript nonce={nonce} />
        <NextIntlClientProvider>
          <SkipLink />
          {children}
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
