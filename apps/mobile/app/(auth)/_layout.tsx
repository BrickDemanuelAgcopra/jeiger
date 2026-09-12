/**
 * The signed-out group.
 *
 * Its whole job is the guard: somebody who already has a session must not be
 * able to reach the sign-in screen — by a stale back stack, by a deep link, or
 * by tapping a notification that arrived while they were on it. Without this,
 * signing in and then pressing Back lands on a login form for an account that
 * is already signed in, and submitting it would rotate their tokens for no
 * reason.
 */

import { Redirect, Stack } from 'expo-router';

import { useSession } from '@/lib/session/use-session';

export default function AuthLayout() {
  const { status } = useSession();

  if (status === 'signed-in') return <Redirect href="/(tabs)" />;

  return <Stack screenOptions={{ headerShown: false }} />;
}
