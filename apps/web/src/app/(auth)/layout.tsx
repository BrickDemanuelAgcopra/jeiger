/**
 * The `(auth)` route group — sign-in, registration, verification, reset, MFA.
 *
 * A route *group* rather than a path segment, so these pages live at `/login`
 * and `/register` rather than `/auth/login`. The URLs are what appear in
 * emails, password managers and share sheets; the grouping is an implementation
 * detail that should not be in them.
 *
 * ## A narrow shell with no navigation
 *
 * Deliberately no `AppHeader`. Somebody on the sign-in page has one thing to
 * do, and a nav bar offering Events and Messages — both of which redirect
 * straight back here — is a set of dead ends. The wordmark links home, which is
 * the one escape that works signed out.
 *
 * ## `<main>` carries the skip link's target
 *
 * `MAIN_CONTENT_ID` is the anchor the root layout's skip link points at. A skip
 * link whose target does not exist announces a bypass that does nothing, so
 * every layout in this app carries the id and `test/a11y/landmarks.test.tsx`
 * asserts the pair.
 *
 * ## A floating glass card (TASK-117s PR-3)
 *
 * The form sits on the kit's `glass` card, lifted with `shadow-float` (baked,
 * `glassFloat`, TASK-117u4) — the
 * kit's floating-panel depth — over the fixed `GlassBackdrop` glow.
 * The inputs inside stay the kit's solid `Input` fields, so what is typed
 * reads on an opaque surface. The content keeps the `max-w-sm` measure it had.
 */

import { cardVariants, cn, glassFloat } from '@jeiger/ui';

import { MAIN_CONTENT_ID } from '@/components/a11y/skip-link';
import { BrandHomeLink } from '@/components/brand/brand-home-link';
import { GlassBackdrop } from '@/components/shell/glass-backdrop';

export default function AuthLayout({
  children,
}: Readonly<{ children: React.ReactNode }>): React.JSX.Element {
  return (
    // `relative` and the slot name are what the sign-up page's product pictures
    // are placed against (TASK-306); below `lg` there is no gutter for them, so
    // the page that has them asks for room above and below the card.
    <div
      data-slot="auth-shell"
      className="relative flex min-h-dvh flex-col items-center justify-center gap-8 px-4 py-10 max-lg:has-[[data-slot=liquid-products]]:py-28"
    >
      {/* Glass v2: the same fixed glow as the consumer pages, so the card has colour to blur. */}
      <GlassBackdrop />
      {/* TASK-231: the logo traces itself here, where there is nothing else to do. */}
      <BrandHomeLink animated />

      <main
        id={MAIN_CONTENT_ID}
        className={cn(
          cardVariants({ variant: 'glass' }),
          'w-full max-w-md p-6 sm:p-8',
          // `shadow-float`, baked like every panel's lift (TASK-117u4).
          glassFloat,
        )}
      >
        {children}
      </main>
    </div>
  );
}
