/**
 * A voucher at the counter, on the phone (TASK-338 · `PAY-4`).
 *
 * Two steps, as on the dashboard, because a voucher is spent in parts: check
 * the code to see what is left on it, then redeem an amount. Checking redeems
 * nothing. A scan only fills the field, and redeeming is always a press: it
 * pays the business and has no undo.
 *
 * The balance on the screen is what the last answer said. Typing another code
 * drops it, and so does a lost answer: the amount may have been redeemed, so
 * the member checks the code again and redeems against what is really left.
 */

import { useRef, useState } from 'react';
import { Text, View } from 'react-native';
import {
  formatRedeemCode,
  normalizeRedeemCode,
  parseGiftAmount,
  type VoucherAtCounter,
  type VoucherRedemption,
} from '@jeiger/contracts';
import { Button, GlassSurface, Input, formatMoney, useTheme } from '@jeiger/ui-native';

import { CodeScanner } from '@/components/business/CodeScanner';
import { Notice } from '@/components/business/parts';
import { checkVoucher, redeemVoucher } from '@/lib/api/business-counter';
import { refusalOf } from '@/lib/api/refusal';
import {
  voucherAtCounterLeft,
  voucherRedeemedMessage,
  voucherRefusal,
} from '@/lib/business/counter-copy';

export function VoucherCounter({ businessId }: { readonly businessId: string }) {
  const theme = useTheme();
  const [typed, setTyped] = useState('');
  const [typedError, setTypedError] = useState<string | undefined>(undefined);
  const [voucher, setVoucher] = useState<VoucherAtCounter | null>(null);
  const [amount, setAmount] = useState('');
  const [amountError, setAmountError] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState<'check' | 'redeem' | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [redeemed, setRedeemed] = useState<VoucherRedemption | null>(null);
  // Two presses in one frame both see `busy` null; the second would redeem the amount twice.
  const sending = useRef(false);

  const enter = (code: string): void => {
    setTyped(code);
    setTypedError(undefined);
    setVoucher(null);
    setAmount('');
    setAmountError(undefined);
    setProblem(null);
    setRedeemed(null);
  };

  const check = async (): Promise<void> => {
    if (sending.current) return;
    const code = normalizeRedeemCode(typed);
    if (code === null) {
      setTypedError('A voucher code is 12 letters and numbers.');
      return;
    }
    sending.current = true;
    setBusy('check');
    setProblem(null);
    setRedeemed(null);
    try {
      setVoucher(await checkVoucher(businessId, code));
    } catch (caught) {
      setVoucher(null);
      setProblem(voucherRefusal(refusalOf(caught, 'That code could not be checked. Try again.')));
    }
    sending.current = false;
    setBusy(null);
  };

  const redeem = async (): Promise<void> => {
    if (sending.current || voucher === null) return;
    const code = normalizeRedeemCode(typed);
    if (code === null) return;
    const amountMinor = parseGiftAmount(amount, voucher.currency);
    if (amountMinor === null) {
      setAmountError('Enter an amount above zero.');
      return;
    }
    if (amountMinor > voucher.balance.redeemableMinor) {
      setAmountError(
        `Only ${formatMoney(voucher.balance.redeemableMinor, voucher.currency)} is left on this voucher.`,
      );
      return;
    }
    sending.current = true;
    setBusy('redeem');
    setProblem(null);
    setRedeemed(null);
    try {
      const done = await redeemVoucher(businessId, code, amountMinor);
      setRedeemed(done);
      setVoucher(done.voucher);
      setAmount('');
    } catch (caught) {
      // What is left is no longer known: the next step is to check the code again.
      setVoucher(null);
      setAmount('');
      setProblem(
        voucherRefusal(refusalOf(caught, 'That voucher could not be redeemed. Try again.')),
      );
    }
    sending.current = false;
    setBusy(null);
  };

  return (
    <GlassSurface padding={theme.space[4]} testID="voucher-counter">
      <View style={{ gap: theme.space[3] }}>
        <Text
          accessibilityRole="header"
          style={{ ...theme.type.title, color: theme.colors.foreground }}
        >
          Redeem a voucher
        </Text>
        <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
          For a deal or a gift certificate sold by this business. A voucher can be spent in parts.
        </Text>
        <CodeScanner
          label="Scan a voucher code"
          accepts={(data) => normalizeRedeemCode(data) !== null}
          onCode={(data) => enter(formatRedeemCode(normalizeRedeemCode(data) ?? data))}
          testID="voucher-scan"
        />
        <Input
          label="The code the customer shows"
          hint="Like K7Q2-9MZX-4TRB. Spaces and dashes don’t matter."
          {...(typedError === undefined ? {} : { error: typedError })}
          value={typed}
          onChangeText={enter}
          autoCapitalize="characters"
          autoCorrect={false}
          autoComplete="off"
          maxLength={40}
          mono
          testID="voucher-code-input"
        />
        <Button
          variant="secondary"
          loading={busy === 'check'}
          disabled={typed.trim() === '' || busy === 'redeem'}
          onPress={() => void check()}
          testID="voucher-check"
        >
          Check the code
        </Button>
        <Notice message={problem} testID="voucher-problem" />

        {voucher === null ? null : (
          <View style={{ gap: theme.space[3] }} testID="voucher-balance">
            <Text style={{ ...theme.type.label, color: theme.colors.foreground }}>
              {voucher.title}
            </Text>
            <Text
              style={{ ...theme.type.bodySm, color: theme.colors.foreground }}
              testID="voucher-left"
            >
              {voucherAtCounterLeft(voucher)}
            </Text>
            {voucher.finePrint.length === 0 ? null : (
              <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
                {voucher.finePrint}
              </Text>
            )}
            {voucher.balance.redeemableMinor === 0 ? null : (
              <>
                <Input
                  label={`Amount to redeem (${voucher.currency})`}
                  {...(amountError === undefined ? {} : { error: amountError })}
                  value={amount}
                  onChangeText={(text) => {
                    setAmount(text);
                    setAmountError(undefined);
                  }}
                  keyboardType="decimal-pad"
                  autoCorrect={false}
                  autoComplete="off"
                  maxLength={12}
                  testID="voucher-amount-input"
                />
                <Button
                  loading={busy === 'redeem'}
                  disabled={amount.trim() === '' || busy === 'check'}
                  onPress={() => void redeem()}
                  testID="voucher-redeem"
                >
                  Redeem
                </Button>
              </>
            )}
          </View>
        )}
        <Notice
          message={redeemed === null ? null : voucherRedeemedMessage(redeemed)}
          tone="success"
          testID="voucher-redeemed"
        />
      </View>
    </GlassSurface>
  );
}
