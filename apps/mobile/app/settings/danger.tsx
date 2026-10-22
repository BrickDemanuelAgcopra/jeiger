/**
 * Your data and your account — export, deletion, erasure (`AUTH-6`).
 *
 * ## Deletion is a state with a deadline, not an event
 *
 * `AccountDeletionResponse` carries `restoreUntil`, and `account-data.ts` says
 * why it is an absolute instant rather than a number of days: *"a client that
 * computes `now + 28d` disagrees with the server by however far its clock has
 * drifted, and this is the date a banner counts down to"*. So the screen shows
 * the server's date. The window is `privacy.deletion_restore_window_days` — a
 * config row — which is the other reason this screen has no number of its own.
 *
 * ## Erasure is the *other* request, and it is not a faster delete
 *
 * Deleting schedules an erasure for the end of the restore window. Requesting
 * immediate erasure gives that window up: after it, nobody can bring the
 * account back — support included. Presenting the two as one button with a
 * checkbox would be the version where somebody ticks it by accident.
 *
 * ## Confirmation is typed, not tapped
 *
 * Both requests are irreversible in different degrees, and a sheet with a
 * Confirm button is dismissed by muscle memory. Typing the word is the standard
 * friction for exactly this, and it is deliberately *not* the account's email —
 * which people have in a password manager and paste without reading.
 */

import { useCallback, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import type { DataRequest } from '@jeiger/contracts';
import { Badge, Button, GlassSurface, Input, Sheet, useTheme } from '@jeiger/ui-native';

import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { describeError } from '@/lib/api/describe';
import { dataRequests, deleteAccount, requestErasure, requestExport } from '@/lib/api/identity';
import { forgetSession } from '@/lib/session/session-store';
import { resetEntitlements } from '@/lib/can';

/** What has to be typed. Short, unambiguous, and not the account's email. */
const CONFIRM_WORD = 'DELETE';

type Pending = 'delete' | 'erase' | null;

export default function DangerScreen() {
  const theme = useTheme();
  const [requests, setRequests] = useState<readonly DataRequest[]>([]);
  const [phase, setPhase] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending>(null);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);

  const read = useCallback(async (): Promise<void> => {
    try {
      setRequests(await dataRequests());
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
      <Screen testID="danger-screen">
        <ScreenHeader title="Your data" />
        <Loading />
      </Screen>
    );
  }

  if (phase === 'failed') {
    return (
      <Screen testID="danger-screen">
        <ScreenHeader title="Your data" />
        <ErrorState
          message={error ?? 'Could not load your requests.'}
          onRetry={() => void read()}
        />
      </Screen>
    );
  }

  const exportAll = async (): Promise<void> => {
    setBusy(true);
    try {
      await requestExport();
      setNotice('Your export is being prepared. You will get a notification when it is ready.');
      await read();
    } catch (caught) {
      setNotice(describeError(caught));
    } finally {
      setBusy(false);
    }
  };

  const confirm = async (): Promise<void> => {
    setBusy(true);

    try {
      if (pending === 'delete') {
        const outcome = await deleteAccount();
        setPending(null);

        /*
         * The session is already gone server-side — deleting signs the account
         * out everywhere, "including the device that asked" — so the local
         * clear is bookkeeping rather than the sign-out itself. Doing it here
         * keeps the app from making 401s against a deleted account.
         */
        resetEntitlements();
        await forgetSession();

        router.replace({
          pathname: '/(auth)/login',
          params: { deletedUntil: outcome.restoreUntil },
        });
        return;
      }

      await requestErasure();
      setPending(null);
      setNotice('Erasure requested. Your account can no longer be restored.');
      await read();
    } catch (caught) {
      setNotice(describeError(caught));
      setPending(null);
    } finally {
      setBusy(false);
      setTyped('');
    }
  };

  return (
    <Screen testID="danger-screen">
      <ScreenHeader title="Your data" subtitle="Export it, or close your account." />

      <ScrollView
        contentContainerStyle={{
          paddingHorizontal: theme.space[4],
          paddingBottom: theme.space[10],
          gap: theme.space[4],
        }}
      >
        <GlassSurface>
          <View style={{ gap: theme.space[2] }}>
            <Text style={{ ...theme.type.title, color: theme.colors.foreground }}>
              Download your data
            </Text>
            <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
              Everything JEIGER holds about you, as one file. It is built in the background and the
              download link expires after a while.
            </Text>
            <Button
              variant="secondary"
              loading={busy}
              onPress={() => void exportAll()}
              testID="request-export"
            >
              Request an export
            </Button>
          </View>
        </GlassSurface>

        {requests.length === 0 ? null : (
          <GlassSurface>
            <View style={{ gap: theme.space[2] }}>
              <Text style={{ ...theme.type.label, color: theme.colors.foregroundMuted }}>
                Your requests
              </Text>
              {requests.map((request) => (
                <View
                  key={request.id}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: theme.space[2],
                  }}
                  testID={`request-${request.id}`}
                >
                  <Text style={{ ...theme.type.bodySm, color: theme.colors.foreground }}>
                    {request.kind === 'export' ? 'Data export' : 'Erasure'}
                  </Text>
                  <Badge size="sm" mono>
                    {request.status}
                  </Badge>
                </View>
              ))}
            </View>
          </GlassSurface>
        )}

        <GlassSurface>
          <View style={{ gap: theme.space[2] }}>
            <Text style={{ ...theme.type.title, color: theme.colors.foreground }}>
              Close your account
            </Text>
            <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
              You will be signed out everywhere. There is a window in which you can bring it back —
              we will tell you the exact date.
            </Text>
            <Button variant="danger" onPress={() => setPending('delete')} testID="delete-account">
              Close my account
            </Button>
          </View>
        </GlassSurface>

        <GlassSurface>
          <View style={{ gap: theme.space[2] }}>
            <Text style={{ ...theme.type.title, color: theme.colors.foreground }}>
              Erase everything now
            </Text>
            <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
              Gives up the restore window. After this, nobody can bring your account back — not you,
              and not JEIGER support.
            </Text>
            <Button variant="ghost" onPress={() => setPending('erase')} testID="request-erasure">
              Request immediate erasure
            </Button>
          </View>
        </GlassSurface>

        {notice === null ? null : (
          <Text
            accessibilityLiveRegion="polite"
            style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}
            testID="danger-notice"
          >
            {notice}
          </Text>
        )}
      </ScrollView>

      <Sheet
        open={pending !== null}
        onClose={() => {
          setPending(null);
          setTyped('');
        }}
        title={pending === 'erase' ? 'Erase everything?' : 'Close your account?'}
        description={
          pending === 'erase'
            ? 'This cannot be undone by anyone.'
            : 'You can bring it back until the date we send you.'
        }
        footer={
          <Button
            variant="danger"
            fullWidth
            loading={busy}
            // The typed word, compared exactly. A case-insensitive match would
            // accept the word somebody typed without reading it.
            disabled={typed !== CONFIRM_WORD}
            onPress={() => void confirm()}
            testID="confirm-danger"
          >
            {pending === 'erase' ? 'Erase everything' : 'Close my account'}
          </Button>
        }
        testID="danger-confirm"
      >
        <Input
          label={`Type ${CONFIRM_WORD} to confirm`}
          value={typed}
          onChangeText={setTyped}
          autoCapitalize="characters"
          autoCorrect={false}
          mono
          testID="danger-confirm-input"
        />
      </Sheet>
    </Screen>
  );
}
