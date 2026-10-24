/**
 * The dating section — `DATE-1`…`DATE-7`, feature map §15 (P73 · TASK-073).
 *
 * The route tree mirrors the web's (`/dating`, `/dating/discover`,
 * `/dating/liked-you`, `/dating/matches`, `/dating/filters`,
 * `/dating/settings`, `/dating/safety`) because the push templates deep-link
 * into it (`LIKED_YOU_DEEP_LINK`), and one stored path must open the same
 * screen on both surfaces.
 *
 * Three things live here rather than in a screen:
 *
 * - **The sign-in redirect**, carrying the section as `next` (checked against
 *   the deep-link allow-list on the way back, `return-path.ts`), because a
 *   push tapped while signed out lands here first.
 * - **The outcome provider** (`outcome.tsx`): "It's a match" must survive the
 *   re-read that removes the card it came from.
 * - **The section switcher**, one row above every screen.
 *
 * Date Mode is *not* checked here. Every dating route answers `mode` when it is
 * off, and each screen draws that refusal as "Turn on Date Mode" — a second
 * check here would be a client rule that could disagree with the pipeline.
 */

import { Redirect, Stack, usePathname } from 'expo-router';

import { DatingTabs } from '@/components/dating/parts';
import { DatingOutcomeBanner, DatingOutcomeProvider } from '@/components/dating/outcome';
import { Screen, ScreenHeader } from '@/components/Screen';
import { useSession } from '@/lib/session/use-session';

export default function DatingLayout() {
  const { status } = useSession();
  const pathname = usePathname();

  if (status === 'signed-out') {
    return <Redirect href={{ pathname: '/(auth)/login', params: { next: pathname } }} />;
  }

  return (
    <DatingOutcomeProvider>
      <Screen insetBottom testID="dating-section">
        <ScreenHeader title="Dating" />
        <DatingTabs />
        <DatingOutcomeBanner />
        {/* Transparent, so each section sits on the screen's glass scene rather than on
            the navigator's default light card colour (TASK-117u4). */}
        <Stack
          screenOptions={{
            headerShown: false,
            animation: 'none',
            contentStyle: { backgroundColor: 'transparent' },
          }}
        />
      </Screen>
    </DatingOutcomeProvider>
  );
}
