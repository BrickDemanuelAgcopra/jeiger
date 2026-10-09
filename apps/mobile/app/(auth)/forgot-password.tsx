/**
 * Ask for a password-reset link (`AUTH-3`).
 *
 * ## The response is the same whether the address exists or not
 *
 * `POST /auth/password/forgot` answers `{ accepted: true }` either way, and
 * that is the design: an endpoint that said "no such account" would be an
 * account-enumeration oracle, and the one thing this screen must not do is
 * report the difference. So there is one success message, and it is written to
 * be true in both cases.
 *
 * ## The reset itself happens on the web
 *
 * The link in the email is `https://jeiger.com/auth/reset-password/:token`,
 * which the universal-link association opens *in this app* — and there is no
 * `app/auth/reset-password/[token].tsx`, so it falls through to the browser.
 * That is deliberate for now: a reset is a credential change, the web screen
 * exists and works (P28), and duplicating it would mean a second place where
 * the password rules are rendered. Recorded in PRD §12.
 */

import { useState } from 'react';
import { Text, View } from 'react-native';
import { router } from 'expo-router';
import { Button, Input, useTheme } from '@jeiger/ui-native';

import { Screen, ScreenHeader } from '@/components/Screen';
import { describeError } from '@/lib/api/describe';
import { forgotPassword } from '@/lib/api/identity';

export default function ForgotPasswordScreen() {
  const theme = useTheme();
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (): Promise<void> => {
    setBusy(true);
    setError(null);

    try {
      await forgotPassword(email.trim());
      setSent(true);
    } catch (caught) {
      setError(describeError(caught));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen scroll insetBottom testID="forgot-password-screen">
      <ScreenHeader title="Reset your password" />

      <View style={{ paddingHorizontal: theme.space[4], gap: theme.space[4] }}>
        {sent ? (
          <>
            <Text
              accessibilityLiveRegion="polite"
              style={{ ...theme.type.body, color: theme.colors.foreground }}
              testID="forgot-password-sent"
            >
              If that address has a JEIGER account, a reset link is on its way. The link opens in
              your browser and expires shortly.
            </Text>
            <Button fullWidth onPress={() => router.replace('/(auth)/login')}>
              Back to sign in
            </Button>
          </>
        ) : (
          <>
            <Input
              label="Email"
              value={email}
              onChangeText={setEmail}
              autoCapitalize="none"
              autoComplete="email"
              keyboardType="email-address"
              testID="forgot-password-email"
            />
            {error === null ? null : (
              <Text
                accessibilityLiveRegion="polite"
                style={{ ...theme.type.bodySm, color: theme.colors.stateExpired }}
              >
                {error}
              </Text>
            )}
            <Button
              fullWidth
              loading={busy}
              onPress={() => void submit()}
              testID="forgot-password-submit"
            >
              Send reset link
            </Button>
          </>
        )}
      </View>
    </Screen>
  );
}
