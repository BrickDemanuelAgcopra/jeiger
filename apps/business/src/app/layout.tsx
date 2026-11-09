/**
 * The root layout — fonts, the skip link, and the two providers every screen
 * below needs.
 *
 * ## `NextIntlClientProvider` wraps everything
 *
 * Unlike `apps/admin`, this app is localised (feature map §35; the prompt's
 * "dashboard language"). The provider is what lets a Client Component call
 * `useTranslations`, and it sits at the root because the language switcher in
 * the shell is one and so is every form below it.
 *
 * ## `CanProvider` too, and it is not the same thing
 *
 * `next-intl` answers "what does this say"; `can()` answers "may this account
 * do it". They are unrelated and both are needed at the root: a `<Gate>` around
 * the featured-product control resolves `masonry.featured.buy` through the BFF,
 * and the provider holds the memo so six gated controls make one request.
 *
 * ## Dark, written by the server
 *
 * `data-theme="dark"` on `<html>` pins the design system's dark palette, so
 * the operating system's light preference no longer decides the first screen —
 * the owner's call for every surface (TASK-117t, ADR-012). There is no theme
 * toggle here, so no script and nothing stored.
 *
 * ## `await headers()` is load-bearing
 *
 * It opts the whole tree out of static prerendering under `cacheComponents`.
 * The CSP carries a per-request nonce, so a statically built shell would ship
 * an inline bootstrap script with no nonce and report on every page view.
 * ADR-035 records the trade.
 */

import type { Metadata, Viewport } from 'next';
import { headers } from 'next/headers';
import localFont from 'next/font/local';
import { NextIntlClientProvider } from 'next-intl';
import { getLocale, getTranslations } from 'next-intl/server';

import './globals.css';
import '@/lib/zod-config';
import { CanProvider } from '@/components/can/can-provider';
import { ZodClientConfig } from '@/components/zod-client';

/*
 * Google's latin subsets, committed in `packages/ui/fonts` and served from this
 * origin (TASK-108g): `next/font/google` fetched them at build time and
 * sometimes met a URL its loader could not parse. `apps/web`'s layout says more.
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
  title: { default: 'JEIGER for Business', template: '%s · JEIGER for Business' },
  description: 'Manage your JEIGER listing, products, bookings and messages.',
  applicationName: 'JEIGER for Business',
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
   * headers. The *public* listing is what wants indexing, and the consumer app
   * renders that.
   */
  robots: { index: false, follow: false, nocache: true },
  formatDetection: { telephone: false },
};

/**
 * Every route in this app waits for a request.
 *
 * `cacheComponents` makes Next try to prerender each page at build time, where
 * there is no request — and every page here reads cookies (the session), the
 * CSP nonce, or the dashboard language, so every one of them would fail. This
 * is the documented way to say "blocking route" for a whole tree, and it is the
 * same line `apps/web` and `apps/admin` carry for the same reason (ADR-035).
 */
export const instant = false;

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  // Dark only, matching `data-theme` below (TASK-117t).
  colorScheme: 'dark',
};

export default async function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>): Promise<React.JSX.Element> {
  await headers();
  const [locale, t] = await Promise.all([getLocale(), getTranslations('app')]);

  return (
    <html
      lang={locale}
      dir="ltr"
      className={`${sora.variable} ${manrope.variable} ${jetbrainsMono.variable}`}
      data-scroll-behavior="smooth"
      data-theme="dark"
    >
      <body className="min-h-dvh bg-canvas jg-glow-fixed text-foreground antialiased">
        <ZodClientConfig />
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50 focus:rounded-md focus:bg-surface focus:px-4 focus:py-2 focus:text-foreground focus:shadow-lg"
        >
          {t('skipToContent')}
        </a>
        <NextIntlClientProvider>
          <CanProvider>{children}</CanProvider>
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
