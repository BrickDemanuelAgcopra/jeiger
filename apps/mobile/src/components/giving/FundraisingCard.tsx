/**
 * A fundraising event's campaign on the event screen — feature map §14 row 6
 * (TASK-103c · `RSVP-5`; ADR-151).
 *
 * The web's section, natively, except the card (q656): **Donate opens the
 * web's `/events/:id/donate`** in the system browser, where Stripe Elements
 * takes the card and the gift, fee and total are shown before it is confirmed.
 * Everything that takes no card is here — the totals bar (`fundraisingTotals`'
 * figures, filled to `fundraisingBarPercent`), the donor list (an anonymous
 * donor has no name, q1036), the donor's own gifts, and pledging and
 * withdrawing a pledge (q1037), which are promises with no money.
 *
 * Which controls appear is `fundraisingDonorActions` over the read and the
 * device's clock — which the server re-judges on every write, so a press after
 * the deadline is refused rather than taken.
 */

import { useCallback, useState } from 'react';
import { Linking, Text, View } from 'react-native';
import {
  fundraisingBarPercent,
  fundraisingDonorActions,
  parseGiftAmount,
  type DonorList,
  type FundraisingView,
} from '@jeiger/contracts';
import {
  Button,
  Checkbox,
  formatMoney,
  FundraisingProgress,
  GlassSurface,
  Input,
  useTheme,
} from '@jeiger/ui-native';

import { describeError } from '@/lib/api/describe';
import { fundraisingDonors, fundraisingView, pledge, withdrawPledge } from '@/lib/api/giving';
import { isRefused } from '@/lib/api/refusal';
import { useDatingRead } from '@/lib/dating/use-dating-read';
import { siteBaseUrl } from '@/lib/env';
import { DONATION_STATUS_LABELS } from '@/lib/giving-copy';

interface Loaded {
  readonly view: FundraisingView | null;
  readonly donors: DonorList | null;
  readonly at: Date;
}

export function FundraisingCard({
  eventId,
  signedIn,
  onSignIn,
}: {
  readonly eventId: string;
  readonly signedIn: boolean;
  readonly onSignIn: () => void;
}): React.JSX.Element | null {
  const theme = useTheme();
  // Re-read on focus too: a donor back from the browser checkout sees their gift.
  const read = useDatingRead(
    useCallback(async (): Promise<Loaded> => {
      const [campaign, list] = await Promise.all([
        fundraisingView(eventId),
        fundraisingDonors(eventId),
      ]);
      return {
        view: campaign === null || isRefused(campaign) ? null : campaign,
        donors: list === null || isRefused(list) ? null : list,
        // The instant the read answered for: what is offered is judged against it,
        // never against a clock read during render (the server re-judges every write).
        at: new Date(),
      };
    }, [eventId]),
  );
  const view = read.value?.view ?? null;
  const donors = read.value?.donors ?? null;
  const [amount, setAmount] = useState('');
  const [anonymous, setAnonymous] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  if (view === null || view.campaign === null) return null;

  const { campaign, mine } = view;
  const { totals } = campaign;
  const money = (minor: number): string => formatMoney(minor, campaign.currency);
  const at = read.value?.at ?? new Date(0);
  const actions = fundraisingDonorActions(view, at);
  const open = mine?.pledge?.status === 'open' ? mine.pledge : null;
  const caption = { ...theme.type.caption, color: theme.colors.foregroundMuted };
  const body = { ...theme.type.bodySm, color: theme.colors.foreground };
  const site = `${siteBaseUrl()}/events/${encodeURIComponent(eventId)}`;
  const closed = campaign.status !== 'active' || Date.parse(campaign.deadline) <= at.getTime();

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

  const facts = [
    `${String(totals.donorCount)} ${totals.donorCount === 1 ? 'donor' : 'donors'}`,
    ...(totals.pledgedMinor > 0 ? [`${money(totals.pledgedMinor)} pledged`] : []),
  ];

  return (
    <GlassSurface testID="fundraising-card">
      <View style={{ gap: theme.space[3] }}>
        <Text style={{ ...theme.type.title, color: theme.colors.foreground }}>Fundraising</Text>

        <FundraisingProgress
          value={fundraisingBarPercent(totals)}
          raised={`${money(totals.raisedMinor)} raised`}
          goal={`of ${money(totals.goalMinor)}`}
          percentLabel={
            totals.goalReached
              ? `${String(totals.percent)}% · goal reached`
              : `${String(totals.percent)}%`
          }
          facts={facts}
          label="Raised towards the goal"
          testID="fundraising-totals"
        />

        <Text style={caption} testID="fundraising-when">
          {campaign.status === 'cancelled'
            ? 'This event was cancelled, so every gift is being refunded.'
            : closed
              ? 'This campaign has closed.'
              : `Taking gifts until ${new Date(campaign.deadline).toLocaleString()}`}
        </Text>

        {actions.includes('donate') ? (
          <View style={{ gap: theme.space[1] }}>
            <Button
              onPress={() => void Linking.openURL(`${site}/donate`)}
              testID="fundraising-donate"
            >
              Donate in your browser
            </Button>
            <Text style={caption}>
              Card details are taken on the JEIGER website. Your gift appears here once the payment
              has settled.
            </Text>
          </View>
        ) : null}

        {actions.includes('keepPledge') && open !== null ? (
          <Button
            variant="secondary"
            onPress={() => void Linking.openURL(`${site}/donate?pledge=1`)}
            testID="fundraising-keep-pledge"
          >
            {`Give your pledged ${money(open.amountMinor)} in your browser`}
          </Button>
        ) : null}

        {!signedIn && campaign.status === 'active' ? (
          <Button variant="secondary" onPress={onSignIn} testID="fundraising-sign-in">
            Sign in to donate or pledge
          </Button>
        ) : null}

        {open === null ? null : (
          <View style={{ gap: theme.space[2] }} testID="fundraising-my-pledge">
            <Text style={body}>{`You pledged ${money(open.amountMinor)}.`}</Text>
            {actions.includes('withdrawPledge') ? (
              <Button
                variant="ghost"
                size="sm"
                loading={busy}
                disabled={busy}
                onPress={() => void run(async () => withdrawPledge(eventId))}
                testID="pledge-withdraw"
              >
                Withdraw my pledge
              </Button>
            ) : null}
          </View>
        )}

        {actions.includes('pledge') ? (
          <View style={{ gap: theme.space[2] }} testID="pledge-form">
            <Text style={{ ...theme.type.label, color: theme.colors.foreground }}>Pledge</Text>
            <Text style={caption}>
              {`A pledge is a promise to give before ${new Date(campaign.deadline).toLocaleDateString()}. No card is taken now, and we’ll remind you.`}
            </Text>
            <Input
              label={`Amount (${campaign.currency})`}
              keyboardType="decimal-pad"
              value={amount}
              onChangeText={setAmount}
              testID="pledge-amount"
            />
            <Checkbox
              label="Keep my name off the donor list"
              checked={anonymous}
              onChange={setAnonymous}
              testID="pledge-anonymous"
            />
            <Button
              variant="secondary"
              loading={busy}
              disabled={busy}
              testID="pledge-submit"
              onPress={() => {
                const minor = parseGiftAmount(amount, campaign.currency);
                if (minor === null) {
                  setMessage('Enter an amount, like 25 or 25.50.');
                  return;
                }
                void run(async () => {
                  await pledge(eventId, { amountMinor: minor, anonymous });
                  setAmount('');
                });
              }}
            >
              Pledge
            </Button>
          </View>
        ) : null}

        {message === null ? null : (
          <Text accessibilityLiveRegion="polite" style={{ ...body, color: theme.colors.danger }}>
            {message}
          </Text>
        )}

        {mine === null || mine.donations.length === 0 ? null : (
          <View style={{ gap: theme.space[1] }} testID="fundraising-my-gifts">
            <Text style={{ ...theme.type.label, color: theme.colors.foreground }}>Your gifts</Text>
            {mine.donations.map((donation) => (
              <Text key={donation.id} style={body}>
                {`${money(donation.amountMinor)} · ${DONATION_STATUS_LABELS[donation.status]}`}
              </Text>
            ))}
          </View>
        )}

        <View style={{ gap: theme.space[1] }}>
          <Text style={{ ...theme.type.label, color: theme.colors.foreground }}>Donors</Text>
          {donors === null || donors.items.length === 0 ? (
            <Text style={caption}>No gifts yet — be the first.</Text>
          ) : (
            <>
              {donors.items.map((entry, index) => (
                <View
                  // oxlint-disable-next-line react/no-array-index-key -- a donor line has no id on the wire; the list is ordered and read-only.
                  key={`${entry.at}-${String(index)}`}
                  style={{ flexDirection: 'row', justifyContent: 'space-between' }}
                  testID="fundraising-donor"
                >
                  <Text style={body}>
                    {entry.anonymous ? 'Anonymous' : (entry.displayName ?? 'A supporter')}
                  </Text>
                  <Text style={caption}>{formatMoney(entry.amountMinor, entry.currency)}</Text>
                </View>
              ))}
              {donors.total > donors.items.length ? (
                <Text style={caption}>
                  {`and ${String(donors.total - donors.items.length)} more`}
                </Text>
              ) : null}
            </>
          )}
        </View>
      </View>
    </GlassSurface>
  );
}
