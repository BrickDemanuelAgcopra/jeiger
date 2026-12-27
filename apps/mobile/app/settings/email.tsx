/**
 * Confirming the account's email with the code that was sent to it (`AUTH-3`,
 * TASK-306, PRD §12 q1509): the phone's `/verify-email`.
 *
 * Opened straight after registering (`?first=1`), and from Settings for
 * somebody who skipped it. The last digit sends the code, and a right one goes
 * on to the profile. Read again whenever the screen is returned to, so an
 * address confirmed on another device is not asked for twice.
 */

import { useCallback, useState } from 'react';
import { Text, View } from 'react-native';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import type { EmailVerificationStatus } from '@jeiger/contracts';
import { Button, Input, useTheme } from '@jeiger/ui-native';

import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { describeError } from '@/lib/api/describe';
import { confirmEmail, emailVerification, resendEmailCode } from '@/lib/api/identity';

export default function ConfirmEmailScreen() {
  const theme = useTheme();
  const { first } = useLocalSearchParams<{ first?: string }>();
  const [status, setStatus] = useState<EmailVerificationStatus | null>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const read = useCallback(async (): Promise<void> => {
    setError(null);
    try {
      setStatus(await emailVerification());
    } catch (caught) {
      setError(describeError(caught));
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void read();
    }, [read]),
  );

  const confirm = async (value: string): Promise<void> => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await confirmEmail(value);
      router.replace('/(tabs)/profile');
    } catch (caught) {
      setError(describeError(caught));
      setCode('');
    } finally {
      setBusy(false);
    }
  };

  const type = (value: string): void => {
    const digits = value.replaceAll(/\D/gu, '').slice(0, status?.codeLength);
    setCode(digits);
    if (!busy && digits.length === status?.codeLength && digits !== code) void confirm(digits);
  };

  const resend = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await resendEmailCode();
      setCode('');
      setNotice('A new code is on its way. The old one no longer works.');
    } catch (caught) {
      setError(describeError(caught));
    } finally {
      setBusy(false);
    }
  };

  if (status === null) {
    return (
      <Screen testID="confirm-email-screen">
        <ScreenHeader title="Confirm your email" />
        {error === null ? <Loading /> : <ErrorState message={error} onRetry={() => void read()} />}
      </Screen>
    );
  }

  const waiting = status.email !== null && !status.verified;

  return (
    <Screen scroll insetBottom testID="confirm-email-screen">
      <ScreenHeader
        title="Confirm your email"
        subtitle={
          waiting
            ? `Type the ${String(status.codeLength)}-digit code we sent to ${status.email ?? ''}.`
            : status.verified
              ? 'Your email is confirmed.'
              : 'Your account has no email address.'
        }
      />

      <View style={{ paddingHorizontal: theme.space[4], gap: theme.space[4] }}>
        {waiting ? (
          <>
            <Input
              label="Confirmation code"
              value={code}
              onChangeText={type}
              keyboardType="number-pad"
              autoComplete="one-time-code"
              textContentType="oneTimeCode"
              mono
              {...(error === null ? {} : { error })}
              testID="confirm-email-code"
            />
            {notice === null ? null : (
              <Text
                accessibilityLiveRegion="polite"
                style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}
              >
                {notice}
              </Text>
            )}
            <Button
              fullWidth
              loading={busy}
              disabled={code.length !== status.codeLength}
              onPress={() => void confirm(code)}
              testID="confirm-email-submit"
            >
              Confirm email
            </Button>
            <Button
              variant="secondary"
              fullWidth
              disabled={busy}
              onPress={() => void resend()}
              testID="confirm-email-resend"
            >
              Send a new code
            </Button>
          </>
        ) : null}

        {first === '1' ? (
          <Button
            variant="secondary"
            fullWidth
            onPress={() => router.replace('/(tabs)')}
            testID="confirm-email-later"
          >
            {waiting ? 'Do this later' : 'Continue'}
          </Button>
        ) : null}
      </View>
    </Screen>
  );
}
