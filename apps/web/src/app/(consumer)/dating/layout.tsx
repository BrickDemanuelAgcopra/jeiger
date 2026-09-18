/**
 * `/dating/*` — the dating section (P72 · TASK-072, feature map §15).
 *
 * Signed-in only: none of these paths is in `PUBLIC_PREFIXES`, so the proxy
 * sends a visitor with no session to sign in before anything renders.
 *
 * The layout holds `DatingOutcomeProvider` because a layout is what an action's
 * revalidation does *not* remount: "It's a match" published by a card survives
 * the re-render that removes the card (see `dating-outcome.tsx`).
 */

import { DatingOutcomeProvider } from '@/components/dating/dating-outcome';

export default function DatingLayout({
  children,
}: {
  readonly children: React.ReactNode;
}): React.JSX.Element {
  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <DatingOutcomeProvider>{children}</DatingOutcomeProvider>
    </div>
  );
}
