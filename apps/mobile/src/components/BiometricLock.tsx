/**
 * The biometric lock, enforced (TASK-109a2, MASVS-AUTH-2, PRD `AUTH-4`).
 *
 * `src/lib/biometrics.ts` and the settings switch have existed since P13, and
 * `session/secure-store.ts` describes the gate as "asked once at unlock" — but
 * nothing asked it. Turning the lock on changed a stored boolean and nothing
 * else. TASK-109a's MASVS run found it.
 *
 * What it does now, when the owner has turned the lock on:
 *
 * - **On a cold start** the app is covered until `authenticate()` passes.
 * - **When the app leaves the foreground** it is covered again — which is also
 *   what the OS snapshots for the app switcher — and the prompt is asked when it
 *   comes back.
 * - **A failed or cancelled prompt** leaves the cover up with an Unlock button.
 *   The device passcode is the fallback (`disableDeviceFallback: false`), so a
 *   face not recognised in the dark is not a lock-out.
 *
 * The app underneath stays mounted, so unlocking does not reset a screen, and
 * it is hidden from assistive technology while covered. With the lock off —
 * the default, and every Detox run — this renders its children and nothing
 * else.
 */

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AppState, StyleSheet, Text, View, type AppStateStatus } from 'react-native';
import { Button, useTheme } from '@jeiger/ui-native';

import { authenticate, isBiometricLockEnabled } from '@/lib/biometrics';

type LockState = 'checking' | 'locked' | 'open';

export const UNLOCK_REASON = 'Unlock JEIGER';

export function BiometricLock({ children }: { children: ReactNode }) {
  const theme = useTheme();
  const [state, setState] = useState<LockState>('checking');
  /** The Unlock button's way in to the effect's prompt. */
  const promptRef = useRef<() => Promise<void>>(async () => undefined);

  useEffect(() => {
    let alive = true;
    let enabled = false;
    let prompting = false;
    // Mirrors `state` for the AppState listener, which must read what it acts on.
    let current: LockState = 'checking';

    const move = (next: LockState): void => {
      if (!alive) return;
      current = next;
      setState(next);
    };
    const readEnabled = async (fallback: boolean): Promise<boolean> => {
      try {
        return await isBiometricLockEnabled();
      } catch {
        return fallback;
      }
    };
    const prompt = async (): Promise<void> => {
      if (prompting) return;
      prompting = true;
      try {
        move((await authenticate(UNLOCK_REASON)) ? 'open' : 'locked');
      } finally {
        prompting = false;
      }
    };
    promptRef.current = prompt;

    // Cold start: open at once when the lock is off, otherwise ask.
    const start = async (): Promise<void> => {
      enabled = await readEnabled(false);
      if (!enabled) {
        move('open');
        return;
      }
      move('locked');
      await prompt();
    };
    void start();

    // Background covers at once (that is what the app switcher snapshots), then
    // re-reads the setting, so turning the lock on or off in settings takes
    // effect from the next background. Returning asks.
    const recheck = async (): Promise<void> => {
      enabled = await readEnabled(enabled);
      move(enabled ? 'locked' : 'open');
    };
    const subscription = AppState.addEventListener('change', (next: AppStateStatus) => {
      if (next === 'background') {
        if (enabled) move('locked');
        void recheck();
      } else if (next === 'active' && enabled && current === 'locked') {
        void prompt();
      }
    });

    return () => {
      alive = false;
      subscription.remove();
    };
  }, []);

  const covered = state !== 'open';

  return (
    <View style={{ flex: 1 }}>
      <View
        style={{ flex: 1 }}
        accessibilityElementsHidden={covered}
        importantForAccessibility={covered ? 'no-hide-descendants' : 'auto'}
      >
        {children}
      </View>
      {covered ? (
        <View
          testID="biometric-lock"
          style={[
            StyleSheet.absoluteFill,
            {
              backgroundColor: theme.colors.canvas,
              alignItems: 'center',
              justifyContent: 'center',
              gap: theme.space[4],
              padding: theme.space[6],
            },
          ]}
        >
          {state === 'locked' ? (
            <>
              <Text
                accessibilityRole="header"
                style={{
                  ...theme.type.bodySm,
                  color: theme.colors.foreground,
                  textAlign: 'center',
                }}
              >
                JEIGER is locked.
              </Text>
              <Button testID="biometric-unlock" onPress={() => void promptRef.current()}>
                Unlock
              </Button>
            </>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
