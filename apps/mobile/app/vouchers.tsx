/**
 * `jeiger://vouchers` — the deals and gift certificates a person bought
 * (TASK-338 · `PAY-4`; the web's `/vouchers`).
 *
 * Each with what is left on it — the paid part, which never expires, and the
 * promotional part with its end date — and a button that shows a code for the
 * counter. The list never carries a code: one is made when it is asked for and
 * replaces the one before, so a screenshot somebody else saw stops working.
 * The code lives in this screen's state only, never storage, never a log.
 *
 * Reading the list also asks about any payment still pending, and the read
 * runs again on focus — a person back from the browser checkout sees what it
 * did without pulling anything.
 */

import { useCallback, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import type { Voucher } from '@jeiger/contracts';
import { Badge, Button, Card, formatMoney, useTheme } from '@jeiger/ui-native';

import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { CodeQr } from '@/components/CodeQr';
import { describeError } from '@/lib/api/describe';
import { myVouchers, revealVoucherCode } from '@/lib/api/vouchers';
import { useDatingRead } from '@/lib/dating/use-dating-read';
import { VOUCHER_STATUS_LABEL, voucherHeldExpiry, voucherLeft } from '@/lib/voucher-copy';

export default function MyVouchersScreen() {
  const theme = useTheme();
  const load = useCallback(() => myVouchers(), []);
  const read = useDatingRead(load);
  const muted = { ...theme.type.bodySm, color: theme.colors.foregroundMuted };

  return (
    <Screen insetBottom testID="my-vouchers-screen">
      <ScreenHeader title="Your vouchers" />
      {read.value === undefined ? (
        read.error === null ? (
          <Loading />
        ) : (
          <ErrorState message={read.error} onRetry={() => void read.reload()} />
        )
      ) : (
        <ScrollView contentContainerStyle={{ padding: theme.space[4], gap: theme.space[3] }}>
          <Text style={muted}>
            Show the code at the business to spend one. You can spend it in parts.
          </Text>
          {read.value.length === 0 ? (
            <Text style={muted} testID="my-vouchers-empty">
              You have not bought a voucher yet.
            </Text>
          ) : (
            read.value.map((voucher) => <VoucherRow key={voucher.id} voucher={voucher} />)
          )}
        </ScrollView>
      )}
    </Screen>
  );
}

function VoucherRow({ voucher }: { readonly voucher: Voucher }): React.JSX.Element {
  const theme = useTheme();
  const [code, setCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const muted = { ...theme.type.bodySm, color: theme.colors.foregroundMuted };

  const reveal = async (): Promise<void> => {
    setBusy(true);
    setProblem(null);
    try {
      setCode(await revealVoucherCode(voucher.id));
    } catch (caught) {
      setProblem(describeError(caught));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card variant="glass" testID={`voucher-${voucher.id}`}>
      <View style={{ gap: theme.space[2] }}>
        <Text
          accessibilityRole="header"
          style={{ ...theme.type.h3, color: theme.colors.foreground }}
        >
          {voucher.title}
        </Text>
        <View style={{ flexDirection: 'row' }}>
          <Badge size="sm" testID={`voucher-status-${voucher.id}`}>
            {VOUCHER_STATUS_LABEL[voucher.status]}
          </Badge>
        </View>

        {voucher.status === 'active' ? (
          <>
            <Text
              style={{ ...theme.type.bodySm, color: theme.colors.foreground }}
              testID={`voucher-left-${voucher.id}`}
            >
              {voucherLeft(voucher)}
            </Text>
            <Text style={muted}>{voucherHeldExpiry(voucher)}</Text>
            {code === null ? null : (
              <View
                style={{
                  padding: theme.space[4],
                  borderRadius: theme.radius.card,
                  backgroundColor: theme.colors.surfaceMuted,
                  alignItems: 'center',
                }}
                accessible
                accessibilityLabel={`Show this at the counter: ${code.split('').join(' ')}`}
              >
                <Text style={{ ...theme.type.caption, color: theme.colors.foregroundMuted }}>
                  Show this at the counter:
                </Text>
                <Text
                  style={{ ...theme.type.h2, color: theme.colors.foreground }}
                  testID={`voucher-code-${voucher.id}`}
                >
                  {code}
                </Text>
                {/* What the counter scans (TASK-338); the characters above are what it types. */}
                <CodeQr
                  value={code}
                  label="Your voucher code, for the business to scan"
                  size={200}
                  testID={`voucher-code-qr-${voucher.id}`}
                />
              </View>
            )}
            {problem === null ? null : (
              <Text accessibilityLiveRegion="polite" style={{ color: theme.colors.danger }}>
                {problem}
              </Text>
            )}
            {voucher.balance.redeemableMinor === 0 ? null : (
              <Button
                variant="secondary"
                size="sm"
                loading={busy}
                accessibilityLabel={
                  code === null
                    ? `Show the code for ${voucher.title}`
                    : `Make a new code for ${voucher.title}`
                }
                onPress={() => void reveal()}
                testID={`voucher-show-code-${voucher.id}`}
              >
                {code === null ? 'Show the code' : 'Make a new code'}
              </Button>
            )}
          </>
        ) : voucher.status === 'pending' ? (
          <Text style={muted}>
            We are waiting for your payment to finish. Come back to this screen in a moment.
          </Text>
        ) : voucher.status === 'refunded' ? (
          <Text style={muted}>
            {`${formatMoney(voucher.refundedMinor, voucher.currency)} was refunded to you.`}
          </Text>
        ) : null}

        {voucher.finePrint.length === 0 ? null : (
          <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
            {voucher.finePrint}
          </Text>
        )}
      </View>
    </Card>
  );
}
