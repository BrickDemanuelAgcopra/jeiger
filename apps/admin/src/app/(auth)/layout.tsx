/**
 * The shell for the one page a signed-out visitor may see.
 *
 * Separate from `(admin)` because it must render **without** a session: the
 * admin layout's first act is to redirect anybody `/me/roles` does not answer
 * for, which would be an infinite loop if the sign-in page lived under it.
 *
 * Deliberately plain. A staff sign-in page carries no marketing, no links to
 * anywhere else, and nothing that names the platform's internals — `proxy.ts`
 * answers 404 outside the allow-list and `X-Robots-Tag` keeps it out of search
 * results, and a page that then advertised what it guards would undo both.
 */

import { Card } from '@jeiger/ui';

export default function AuthLayout({
  children,
}: {
  readonly children: React.ReactNode;
}): React.JSX.Element {
  return (
    <main id="main" className="mx-auto flex min-h-dvh max-w-md flex-col justify-center px-4 py-16">
      {/* One floating glass panel over the canvas (ADR-012, TASK-117u); the fields inside stay solid. */}
      <Card variant="glass" className="p-6 sm:p-8">
        {children}
      </Card>
    </main>
  );
}
