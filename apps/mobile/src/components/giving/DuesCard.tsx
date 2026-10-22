/**
 * Membership dues on a group screen — feature map §14 row 7, "Pay"
 * (TASK-103c · `RSVP-5`; ADR-150).
 *
 * The web's dues panel, natively, with one difference: **the card is the
 * web's** (q656). Joining and paying an owed period charge a card — a saved
 * one on-session, which the bank may challenge — and this app has no Stripe
 * SDK, so those two open the group page in the system browser, where the panel
 * runs the challenge or the card step. Everything else is here: the plan, the
 * price for this member (fee included, from the read), where they stand,
 * **stopping** (never gated), and **resuming** dues set to stop, which carries
 * the cycle on without a charge.
 *
 * Which controls appear is `memberDuesActions` in contracts — the decision the
 * web draws from — so the two clients cannot offer different things.
 */

import { useCallback, useRef, useState } from 'react';
import { Linking, Text, View } from 'react-native';
import { memberDuesActions, type GroupDuesView, type MemberDues } from '@jeiger/contracts';
import { Badge, Button, formatMoney, GlassSurface, useTheme } from '@jeiger/ui-native';

import { describeError } from '@/lib/api/describe';
import { cancelDues, groupDues, resumeDues } from '@/lib/api/giving';
import { isRefused } from '@/lib/api/refusal';
import { useIdempotencyKey } from '@/lib/api/idempotency';
import { useDatingRead } from '@/lib/dating/use-dating-read';
import { siteBaseUrl } from '@/lib/env';
import { duesStatusLine, MEMBER_DUES_BADGES, PER_INTERVAL } from '@/lib/giving-copy';

export function DuesCard({
  groupId,
  slug,
}: {
  readonly groupId: string;
  readonly slug: string;
}): React.JSX.Element | null {
  const theme = useTheme();
  const keyFor = useIdempotencyKey();
  /** Each completed resume ends a decision: stopping and resuming again is a new one. */
  const resumes = useRef(0);
  // Re-read on focus too: a member back from the browser checkout sees what it did.
  const read = useDatingRead(
    useCallback(async (): Promise<GroupDuesView | null> => {
      const answer = await groupDues(groupId);
      // A refusal (dues off here) draws no card: the group screen is not about dues.
      return answer === null || isRefused(answer) ? null : answer;
    }, [groupId]),
  );
  const view = read.value ?? null;
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [handOff, setHandOff] = useState(false);

  if (view === null || (view.plan === null && view.mine === null)) return null;

  const { plan, mine, price } = view;
  const actions = memberDuesActions(view);
  const caption = { ...theme.type.caption, color: theme.colors.foregroundMuted };
  const body = { ...theme.type.bodySm, color: theme.colors.foreground };
  const trial = view.trialAvailable && plan !== null && plan.trialDays > 0;
  const total = price === null ? null : formatMoney(price.totalMinor, price.currency);
  const openWeb = (): void => {
    void Linking.openURL(`${siteBaseUrl()}/groups/${encodeURIComponent(slug)}`);
  };

  const run = async (what: () => Promise<unknown>): Promise<void> => {
    setBusy(true);
    setMessage(null);
    try {
      await what();
      await read.reload();
    } catch (caught) {
      setMessage(describeError(caught));
    } finally {
      setBusy(false);
    }
  };

  return (
    <GlassSurface testID="dues-card">
      <View style={{ gap: theme.space[2] }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space[2] }}>
          <Text style={{ ...theme.type.title, color: theme.colors.foreground, flex: 1 }}>
            Membership dues
          </Text>
          {mine === null || mine.status === 'cancelled' ? null : (
            <Badge size="sm" testID="dues-status">
              {MEMBER_DUES_BADGES[mine.status]}
            </Badge>
          )}
        </View>

        {plan === null || plan.status !== 'active' ? (
          <Text style={caption}>This group no longer takes dues.</Text>
        ) : (
          <>
            <Text style={body} testID="dues-price">
              {PER_INTERVAL[plan.interval](formatMoney(plan.amountMinor, plan.currency))}
            </Text>
            {price === null ? null : price.feeExempt ? (
              <Text style={caption} testID="dues-fee">
                No service fee on your plan.
              </Text>
            ) : price.feeMinor === 0 ? null : (
              <Text style={caption} testID="dues-fee">
                {`Plus a ${formatMoney(price.feeMinor, price.currency)} service fee — ${total ?? ''} each time.`}
              </Text>
            )}
            {trial && actions.includes('join') ? (
              <Text style={body} testID="dues-trial">
                {`Your first ${String(plan.trialDays)} ${plan.trialDays === 1 ? 'day is' : 'days are'} free.`}
              </Text>
            ) : null}
          </>
        )}

        {mine === null ? null : <MineLines mine={mine} />}

        {actions.includes('join') ? (
          price === null ? (
            <Text style={caption}>The price can’t be shown right now, so joining is paused.</Text>
          ) : (
            <Button onPress={openWeb} testID="dues-join">
              {trial
                ? 'Start your free trial in your browser'
                : `Join for ${total ?? ''} in your browser`}
            </Button>
          )
        ) : null}

        {actions.includes('pay') && mine?.openCharge != null ? (
          <Button onPress={openWeb} testID="dues-pay">
            {`Pay ${
              mine.status === 'lapsed' && total !== null
                ? total
                : formatMoney(mine.openCharge.totalMinor, mine.openCharge.currency)
            } in your browser`}
          </Button>
        ) : null}

        {actions.includes('join') || actions.includes('pay') ? (
          <Text style={caption}>
            Card details are taken on the JEIGER website. Dues renew on your saved card until you
            stop them.
          </Text>
        ) : null}

        {actions.includes('resume') ? (
          <Button
            variant="secondary"
            loading={busy}
            disabled={busy}
            testID="dues-resume"
            onPress={() =>
              void run(async () => {
                const result = await resumeDues(
                  groupId,
                  keyFor(`resume:${groupId}:${String(resumes.current)}`),
                );
                resumes.current += 1;
                // The period ended between the read and the press: the API charged the
                // saved card and the bank wants the member. That finishes on the web.
                if (result.dues.status === 'pending' && result.clientSecret !== null) {
                  setHandOff(true);
                }
              })
            }
          >
            Keep paying dues
          </Button>
        ) : null}

        {handOff ? (
          <View style={{ gap: theme.space[2] }}>
            <Text style={body} testID="dues-hand-off">
              Your bank wants to confirm this payment. Finish it in your browser.
            </Text>
            <Button variant="secondary" onPress={openWeb}>
              Open in your browser
            </Button>
          </View>
        ) : null}

        {actions.includes('cancel') ? (
          <View style={{ gap: theme.space[1] }}>
            <Button
              variant="ghost"
              size="sm"
              loading={busy}
              disabled={busy}
              testID="dues-cancel"
              onPress={() => void run(async () => cancelDues(groupId))}
            >
              Stop paying dues
            </Button>
            <Text style={caption}>
              Paid-up dues end with the period you paid for. Nothing is refunded by stopping.
            </Text>
          </View>
        ) : null}

        {message === null ? null : (
          <Text
            accessibilityLiveRegion="polite"
            style={{ ...theme.type.bodySm, color: theme.colors.danger }}
          >
            {message}
          </Text>
        )}
      </View>
    </GlassSurface>
  );
}

function MineLines({ mine }: { readonly mine: MemberDues }): React.JSX.Element {
  const theme = useTheme();
  const body = { ...theme.type.bodySm, color: theme.colors.foreground };
  return (
    <View style={{ gap: theme.space[1] }} testID="dues-mine">
      <Text style={body}>{duesStatusLine(mine)}</Text>
      {mine.openCharge === null || mine.status === 'pending' ? null : (
        <Text style={body} testID="dues-owed">
          {`Owed: ${formatMoney(mine.openCharge.totalMinor, mine.openCharge.currency)}`}
        </Text>
      )}
    </View>
  );
}
