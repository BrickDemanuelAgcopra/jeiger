/**
 * The devices that receive push, and the sessions that are signed in
 * (`NOT-1`, `AUTH-4`, feature map §1's "session & device administration").
 *
 * Two lists, and they are **not** the same thing — which is the point worth
 * knowing before adding to either:
 *
 * - **Devices** are push addresses (`device_tokens`, P34). A row here says
 *   "notifications go to this handset". Removing one stops the notifications
 *   and leaves the session alone.
 * - **Sessions** are refresh-token families (`user_sessions`, PDD §15).
 *   Revoking one signs that device out. It stops notifications too, eventually
 *   — but only because nothing re-registers.
 *
 * Showing them together and labelling them separately is what stops "I removed
 * my old phone and it is still signed in" from being a support ticket.
 *
 * ## A disabled device is shown, with its reason
 *
 * `GET /me/devices` includes rows a provider reported gone, so the list is the
 * length the owner expects and "why did my tablet stop?" has an answer. The
 * two reasons are the only two a provider gives: `unregistered` (uninstalled,
 * or the OS rotated the token) and `removed_by_user`.
 */

import { useCallback, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import {
  RegisteredDevicesSchema,
  type RegisteredDevice,
  type SessionSummary,
} from '@jeiger/contracts';
import { Badge, Button, Card, useTheme } from '@jeiger/ui-native';

import { api } from '@/lib/api/client';
import { describeError } from '@/lib/api/describe';
import { revokeSession, sessions } from '@/lib/api/identity';
import { EmptyState, ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { registerDeviceForPush, unregisterDevice } from '@/lib/push/register';

export default function DevicesScreen() {
  const theme = useTheme();
  const [devices, setDevices] = useState<readonly RegisteredDevice[]>([]);
  const [signedIn, setSignedIn] = useState<readonly SessionSummary[]>([]);
  const [phase, setPhase] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const read = useCallback(async (): Promise<void> => {
    try {
      const [deviceList, sessionList] = await Promise.all([
        api({ path: '/me/devices' }, RegisteredDevicesSchema.loose()),
        sessions(),
      ]);
      setDevices(deviceList.devices);
      setSignedIn(sessionList.sessions);
      setPhase('ready');
    } catch (caught) {
      setError(describeError(caught));
      setPhase('failed');
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void read();
    }, [read]),
  );

  if (phase === 'loading') {
    return (
      <Screen testID="devices-screen">
        <ScreenHeader title="Devices" />
        <Loading />
      </Screen>
    );
  }

  if (phase === 'failed') {
    return (
      <Screen testID="devices-screen">
        <ScreenHeader title="Devices" />
        <ErrorState message={error ?? 'Could not load your devices.'} onRetry={() => void read()} />
      </Screen>
    );
  }

  return (
    <Screen testID="devices-screen">
      <ScreenHeader title="Devices" subtitle="Where notifications go, and what is signed in." />

      <ScrollView
        contentContainerStyle={{
          paddingHorizontal: theme.space[4],
          paddingBottom: theme.space[10],
          gap: theme.space[4],
        }}
      >
        <Text
          accessibilityRole="header"
          style={{ ...theme.type.label, color: theme.colors.foregroundMuted }}
        >
          Push notifications
        </Text>

        {devices.length === 0 ? (
          <EmptyState
            icon="bell"
            title="No devices registered"
            message="This handset registers itself when you allow notifications."
            action={
              <Button
                variant="secondary"
                size="sm"
                onPress={() => {
                  void (async () => {
                    const outcome = await registerDeviceForPush();
                    setNotice(
                      outcome.outcome === 'registered'
                        ? 'This device is registered.'
                        : outcome.outcome === 'denied'
                          ? 'Notifications are switched off for JEIGER in your system settings.'
                          : 'This device cannot receive push notifications.',
                    );
                    await read();
                  })();
                }}
                testID="register-device"
              >
                Register this device
              </Button>
            }
            testID="devices-empty"
          />
        ) : (
          devices.map((device) => (
            <Card variant="glass" key={device.id} testID={`device-${device.id}`}>
              <View style={{ gap: theme.space[2] }}>
                <View
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: theme.space[2],
                  }}
                >
                  <Text style={{ ...theme.type.body, color: theme.colors.foreground, flex: 1 }}>
                    {device.deviceName ?? device.platform}
                  </Text>
                  {device.disabledAt === null ? (
                    <Badge tone="success" size="sm">
                      Active
                    </Badge>
                  ) : (
                    <Badge tone="neutral" size="sm">
                      {device.disabledReason === 'unregistered' ? 'Stopped' : 'Removed'}
                    </Badge>
                  )}
                </View>

                <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
                  {/*
                    The fingerprint, so a user can tell two identical handsets
                    apart, and never the token — `RegisteredDevice` has no field
                    for one.
                  */}
                  {device.platform} · {device.tokenFingerprint}
                  {device.appVersion === null ? '' : ` · v${device.appVersion}`}
                </Text>

                {device.disabledAt === null ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    onPress={() => {
                      void unregisterDevice(device.id)
                        .then(read)
                        .catch((caught: unknown) => setNotice(describeError(caught)));
                    }}
                    testID={`remove-device-${device.id}`}
                  >
                    Stop notifying this device
                  </Button>
                ) : device.disabledReason === 'unregistered' ? (
                  <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
                    The app was removed, or the notification token changed. Opening JEIGER on it
                    registers it again.
                  </Text>
                ) : null}
              </View>
            </Card>
          ))
        )}

        <Text
          accessibilityRole="header"
          style={{ ...theme.type.label, color: theme.colors.foregroundMuted }}
        >
          Signed in
        </Text>

        {signedIn.map((session) => (
          <Card variant="glass" key={session.id} testID={`session-${session.id}`}>
            <View style={{ gap: theme.space[2] }}>
              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: theme.space[2],
                }}
              >
                <Text style={{ ...theme.type.body, color: theme.colors.foreground, flex: 1 }}>
                  {session.device?.userAgent ?? session.device?.platform ?? 'Unknown device'}
                </Text>
                {session.current ? (
                  <Badge tone="uv" size="sm">
                    This device
                  </Badge>
                ) : null}
              </View>

              {/*
                No location, in any form. `SessionSummary`'s own note: the IP is
                stored hashed so support can tell two places apart, and
                rendering it back — even hashed — would make it a location
                history. P12 owns that, behind a lawful-basis flag.
              */}
              <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
                Last used {new Date(session.lastUsedAt).toLocaleDateString()}
              </Text>

              {session.current ? null : (
                <Button
                  variant="ghost"
                  size="sm"
                  onPress={() => {
                    void revokeSession(session.id)
                      .then(read)
                      .catch((caught: unknown) => setNotice(describeError(caught)));
                  }}
                  testID={`revoke-${session.id}`}
                >
                  Sign this device out
                </Button>
              )}
            </View>
          </Card>
        ))}

        {notice === null ? null : (
          <Text
            accessibilityLiveRegion="polite"
            style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}
            testID="devices-notice"
          >
            {notice}
          </Text>
        )}
      </ScrollView>
    </Screen>
  );
}
