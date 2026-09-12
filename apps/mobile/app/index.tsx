/**
 * The entry route: signed in → the tabs, signed out → sign in.
 *
 * A `<Redirect>` rather than a `useEffect` that navigates, and the difference
 * matters on a phone: an effect renders this screen first and then pushes,
 * which is a visible frame of nothing followed by an animated transition. A
 * redirect during render replaces the route before anything is drawn.
 *
 * `status` is never `loading` here — `app/_layout.tsx` holds the splash screen
 * until the keychain has been read — so there is no third branch and no
 * spinner. The `loading` case is handled by not rendering the router at all,
 * which is the only way to avoid showing the sign-in screen to somebody who is
 * already signed in.
 */

import { Redirect } from 'expo-router';

import { useSession } from '@/lib/session/use-session';

export default function Index() {
  const { status } = useSession();

  // Defensive, and unreachable through the root layout: a `loading` state that
  // reached here would redirect to sign-in and then bounce, which is the flash
  // the layout exists to prevent.
  if (status === 'loading') return null;

  return <Redirect href={status === 'signed-in' ? '/(tabs)' : '/(auth)/login'} />;
}
