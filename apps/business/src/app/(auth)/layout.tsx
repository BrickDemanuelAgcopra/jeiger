/**
 * The shell for the one page a signed-out visitor may see.
 *
 * Separate from `(dashboard)` because it must render **without** a session:
 * that layout's first act is to read `GET /me/businesses`, which would be an
 * infinite loop if the sign-in page lived under it.
 *
 * Deliberately plain. This is a back office, so there is no marketing here and
 * nothing that names the platform's internals — the consumer app is where a
 * business owner is persuaded to sign up, and this is where they come back.
 */

import { Wordmark } from '@jeiger/ui';

export default function AuthLayout({
  children,
}: {
  readonly children: React.ReactNode;
}): React.JSX.Element {
  return (
    <main
      id="main"
      className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-8 px-6 py-16"
    >
      <Wordmark />
      {children}
    </main>
  );
}
