/**
 * What the invitation is for, above the answer (`CS-4`, `CS-3`).
 *
 * The link screen and the in-app screen show the same thing, because it is the
 * same invitation — only the way the reader arrived differs. So this is one
 * component and `AnswerForm` is another, and the two screens are thin.
 *
 * The apportionment is `CostShareTable` from `@jeiger/ui-native`, read-only: a
 * participant looking at an invitation is being told what the split is, not
 * editing it. Under the RPS Challenge the rows carry `pct: null` until the game
 * binds them, which the table renders as the unknown it is.
 */

import { Text, View } from 'react-native';
import { formatEventWhen, type InvitationView } from '@jeiger/contracts';
import { Badge, CostShareTable, formatMoney, GlassSurface, useTheme } from '@jeiger/ui-native';

import { Countdown } from './Countdown';

export interface InvitationDetailsProps {
  readonly view: InvitationView;
  /** The instant the invitation was read, for the countdown. */
  readonly now: number;
  readonly testID?: string;
}

export function InvitationDetails({ view, now, testID }: InvitationDetailsProps) {
  const theme = useTheme();
  const when = formatEventWhen(view, 'en-GB');

  return (
    <View style={{ gap: theme.space[4] }} testID={testID}>
      <GlassSurface testID="invitation-summary">
        <View style={{ gap: theme.space[2] }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space[2] }}>
            <Badge state={view.state} size="sm" />
            <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
              {view.eventType === 'date' ? 'Date Event' : 'Meetup'}
            </Text>
          </View>

          <Text style={{ ...theme.type.title, color: theme.colors.foreground }}>
            {view.title ?? 'Untitled event'}
          </Text>
          <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
            {`${view.organizerName} invited you`}
          </Text>

          {when === undefined ? (
            <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundSubtle }}>
              No time set yet
            </Text>
          ) : (
            <Text style={{ ...theme.type.bodySm, color: theme.colors.foreground }}>{when}</Text>
          )}

          {view.venue === null ? null : (
            <Text style={{ ...theme.type.bodySm, color: theme.colors.foreground }}>
              {view.venue.name}
            </Text>
          )}

          {view.description === null ? null : (
            <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
              {view.description}
            </Text>
          )}

          {view.expiresAt === null ? null : <Countdown expiresAt={view.expiresAt} now={now} />}
        </View>
      </GlassSurface>

      {view.products.length === 0 ? null : (
        <GlassSurface testID="invitation-themes">
          <View style={{ gap: theme.space[2] }}>
            <Text style={{ ...theme.type.label, color: theme.colors.foregroundMuted }}>Themes</Text>
            {view.products.map((product) => (
              <View
                key={product.id}
                style={{
                  flexDirection: 'row',
                  justifyContent: 'space-between',
                  gap: theme.space[3],
                }}
              >
                <Text style={{ ...theme.type.bodySm, color: theme.colors.foreground, flex: 1 }}>
                  {product.name}
                </Text>
                {product.priceMinor === null || product.currency === null ? null : (
                  <Text style={{ ...theme.type.price, color: theme.colors.foreground }}>
                    {formatMoney(product.priceMinor, product.currency)}
                  </Text>
                )}
              </View>
            ))}
          </View>
        </GlassSurface>
      )}

      {view.scheme === null || view.rows.length === 0 ? null : (
        <CostShareTable
          rows={view.rows.map((row) => ({
            id: row.party,
            name: row.name,
            role: row.role,
            // `null` under the RPS Challenge, until the game binds it. The
            // table renders the scheme's own "decided by the game" line rather
            // than a share, so zero here is never read as a share of nothing.
            percent: row.pct ?? 0,
            ...(row.status === null ? {} : { status: row.status }),
          }))}
          totalMinor={view.estimate.effectiveMinor}
          currency={view.estimate.currency}
          scheme={view.scheme}
          testID="invitation-cost-share"
        />
      )}
    </View>
  );
}
