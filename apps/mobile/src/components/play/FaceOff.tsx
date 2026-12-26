/**
 * The two hands of the phone's 3D arena and the hall they fight in (TASK-302,
 * PRD §12 q1505): the website's own arena, carried in the app as one page and
 * played offline in a web view.
 *
 * One arena and not two on purpose. The bout, the crowd and the timing are the
 * website's `face-off-motion.ts` and `hall.ts`, built by
 * `apps/web/scripts/build-phone-arena.mjs` into `assets/arena/arena-page.json`;
 * a test there rebuilds it and compares, so the two cannot drift apart.
 *
 * This half owns the clock, as the website's `face-off.tsx` does. A new cycle
 * result plays a round — pump, bout, explosion, winner — then the seats follow
 * the live pose again. A result the arena opened on is not replayed. The page
 * is told who won, by the server's result, and decides nothing.
 *
 * The page may load nothing and go nowhere: it has no origin, its own policy
 * forbids the network, and every navigation is refused. A device that cannot
 * draw it, or has not within `READY_MS`, gets the 2D arena.
 *
 * Decoration: hidden from accessibility. A screen reader has the arena's
 * description sentence; the picks are made in `RpsPickPanel` below.
 */
import {
  PhoneArenaEventSchema,
  seatView,
  seatsForResult,
  type PhoneArenaScene,
  type PhoneArenaState,
  type RpsCycleResult,
  type RpsHandKind,
  type ScenePose,
} from '@jeiger/contracts';
import { useTheme } from '@jeiger/ui-native';
import { useEffect, useMemo, useRef, useState } from 'react';
import { View } from 'react-native';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';

import ARENA from '../../../assets/arena/arena-page.json';

export type FaceOffStage = 'live' | 'round' | 'show';

/** A decided cycle to its result card: the winner is out and has been looked at. */
export const ROUND_HOLD_MS = ARENA.timings.holdMs;
/** A page that has not said it is ready by then is not going to. */
export const READY_MS = 10_000;

export interface FaceOffProps {
  readonly pose: ScenePose;
  readonly skin: PhoneArenaScene['skin'];
  readonly hands: PhoneArenaScene['hands'];
  /** The server's newest decided cycle, from this viewer's side (`newestCycle`). */
  readonly result: RpsCycleResult | undefined;
  /** What this viewer has chosen and not yet committed. Never the opponent's. */
  readonly picked: RpsHandKind | null;
  /** This viewer has committed this cycle, or the reveal is running. */
  readonly armed: boolean;
  /** Told each stage, so the screen can keep the score back until it is seen. */
  readonly onStage?: (stage: FaceOffStage) => void;
  readonly onUnavailable: () => void;
  readonly testID?: string;
}

/** A state as the script that hands it to the page. */
function script(state: string): string {
  return `globalThis.jeigerArena.set(${state});true;`;
}

export function FaceOff({
  pose,
  skin,
  hands,
  result,
  picked,
  armed,
  onStage,
  onUnavailable,
  testID = 'rps-face-off',
}: FaceOffProps) {
  const theme = useTheme();
  const page = useRef<WebView>(null);
  const [ready, setReady] = useState(false);

  /* ------------------------------------------------------------- the clock */
  const [stage, setStage] = useState<FaceOffStage>('live');
  // The cycle on screen when this arena opened: not replayed.
  const seen = useRef(result?.cycleNo ?? 0);
  const cycleNo = result?.cycleNo ?? 0;
  const drawn = result?.outcome === 'draw';
  useEffect(() => {
    if (cycleNo <= seen.current) return undefined;
    seen.current = cycleNo;
    setStage('round');
    const { burstAtMs, drawnAtMs, showDrawMs, showWinnerMs } = ARENA.timings;
    const told = drawn ? drawnAtMs : burstAtMs;
    const toShow = setTimeout(() => setStage('show'), told);
    const toLive = setTimeout(() => setStage('live'), told + (drawn ? showDrawMs : showWinnerMs));
    return () => {
      clearTimeout(toShow);
      clearTimeout(toLive);
    };
  }, [cycleNo, drawn]);

  const tell = useRef({ onStage, onUnavailable });
  useEffect(() => {
    tell.current = { onStage, onUnavailable };
  });
  useEffect(() => {
    tell.current.onStage?.(stage);
  }, [stage]);

  /* -------------------------------------------------------------- the page */
  const round = useMemo(
    () =>
      stage === 'live' || result === undefined
        ? null
        : { cycleNo: result.cycleNo, seats: seatsForResult(result) },
    [stage, result],
  );
  const state = JSON.stringify({
    scene: { skin, hands, ring: pose.ring, urgent: pose.urgent, mood: pose.mood },
    live: { me: seatView(pose.me, false), opponent: seatView(pose.opponent, false) },
    picked,
    armed,
    round,
  } satisfies PhoneArenaState);
  useEffect(() => {
    if (ready) page.current?.injectJavaScript(script(state));
  }, [ready, state]);

  const fail = (): void => tell.current.onUnavailable();
  useEffect(() => {
    if (ready) return undefined;
    const timer = setTimeout(() => tell.current.onUnavailable(), READY_MS);
    return () => clearTimeout(timer);
  }, [ready]);

  const onMessage = (event: WebViewMessageEvent): void => {
    let said: unknown;
    try {
      said = JSON.parse(event.nativeEvent.data);
    } catch {
      return;
    }
    const message = PhoneArenaEventSchema.safeParse(said);
    if (!message.success) return;
    if (message.data.type === 'ready') setReady(true);
    else fail();
  };

  return (
    <View
      testID={testID}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 }}
    >
      {/* What the arena is doing, for tests: the page inside has no test ids. */}
      <View testID={`${testID}-${stage}`} />
      <WebView
        ref={page}
        testID={`${testID}-page`}
        source={{ html: ARENA.html }}
        originWhitelist={['about:blank']}
        onShouldStartLoadWithRequest={(request) => request.url === 'about:blank'}
        onMessage={onMessage}
        onError={fail}
        onRenderProcessGone={fail}
        onContentProcessDidTerminate={fail}
        javaScriptEnabled
        domStorageEnabled={false}
        cacheEnabled={false}
        allowFileAccess={false}
        geolocationEnabled={false}
        setSupportMultipleWindows={false}
        scrollEnabled={false}
        bounces={false}
        overScrollMode="never"
        textInteractionEnabled={false}
        showsHorizontalScrollIndicator={false}
        showsVerticalScrollIndicator={false}
        style={{ flex: 1, backgroundColor: theme.palette.regolith0 }}
      />
    </View>
  );
}
