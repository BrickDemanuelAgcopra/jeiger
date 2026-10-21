/**
 * Share Date — the time and place of a confirmed Date Event, to somebody the
 * dater trusts (`DATE-6`; P69's API, P72's web panel, P73 on the phone).
 *
 * ## The link goes straight to the OS share sheet
 *
 * `POST /events/:id/share-date` is the only time the link exists outside the
 * database (only its hash is stored), so the phone hands it to `Share.share`
 * the moment it arrives — the person picks WhatsApp, Messages or anything else
 * their phone offers — and then drops it. A re-read lists the live share
 * (contacts, views, expiry) **without** the link; minting again revokes the
 * last one, and "Turn off link" works at once.
 *
 * Named contacts are optional: JEIGER sends them the link itself by email or
 * SMS (`dating.share_date`). A value with an `@` is an address, anything else
 * a number; the schema checks both.
 */

import { useState } from 'react';
import { Share, Text, View } from 'react-native';
import type { DateShare, DateShareContactWrite } from '@jeiger/contracts';
import { Button, GlassSurface, Icon, Input, useTheme } from '@jeiger/ui-native';

import { refusalOf } from '@/lib/api/dating';
import { dateShare, revokeDateShare, shareDate } from '@/lib/api/share-date';

interface ContactRow {
  name: string;
  value: string;
}

/** Rows the person filled in, as the write shape. Empty rows are dropped. */
export function contactsOf(rows: readonly ContactRow[]): DateShareContactWrite[] {
  return rows
    .map((row) => ({ name: row.name.trim(), value: row.value.trim() }))
    .filter((row) => row.name.length > 0 || row.value.length > 0)
    .map((row) =>
      row.value.includes('@')
        ? { name: row.name, email: row.value }
        : { name: row.name, phone: row.value },
    );
}

export function ShareDatePanel({
  eventId,
  initial,
}: {
  eventId: string;
  initial: DateShare | null;
}) {
  const theme = useTheme();
  const [live, setLive] = useState<DateShare | null>(initial);
  const [rows, setRows] = useState<ContactRow[]>([{ name: '', value: '' }]);
  const [busy, setBusy] = useState<'create' | 'revoke' | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const create = async (): Promise<void> => {
    setBusy('create');
    setMessage(null);
    try {
      const contacts = contactsOf(rows);
      const created = await shareDate(eventId, contacts.length === 0 ? {} : { contacts });
      setLive(created.share);
      setRows([{ name: '', value: '' }]);
      // The only moment the link exists here. See the header.
      await Share.share({ message: created.url, url: created.url });
    } catch (caught) {
      setMessage(
        caught instanceof Error && caught.name === 'ZodError'
          ? 'Check the contacts: a name and an email address or phone number each.'
          : refusalOf(caught, 'That date could not be shared.').message,
      );
    } finally {
      setBusy(null);
    }
  };

  const revoke = async (): Promise<void> => {
    setBusy('revoke');
    setMessage(null);
    try {
      await revokeDateShare(eventId);
      setLive(await dateShare(eventId));
      setMessage('The link is off.');
    } catch (caught) {
      setMessage(refusalOf(caught, 'That link could not be turned off.').message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <GlassSurface testID="share-date-panel">
      <View style={{ gap: theme.space[3] }}>
        <Text style={{ ...theme.type.h3, color: theme.colors.foreground }}>Share Date</Text>
        <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
          Send the time and place of this date to someone you trust. The link always shows the date
          as it is now, and you can turn it off.
        </Text>

        {live === null ? null : (
          <View style={{ gap: theme.space[1] }} testID="share-date-live">
            <Text style={{ ...theme.type.bodySm, color: theme.colors.foreground }}>
              {live.expiresAt === null
                ? 'A link is live.'
                : `A link is live until ${new Date(live.expiresAt).toLocaleString()}.`}
            </Text>
            {live.contacts.length === 0 ? null : (
              <Text style={{ ...theme.type.caption, color: theme.colors.foregroundMuted }}>
                {`Sent to ${live.contacts.map((contact) => contact.name).join(', ')}.`}
              </Text>
            )}
            <Text style={{ ...theme.type.caption, color: theme.colors.foregroundMuted }}>
              {live.viewCount === 1 ? 'Opened once.' : `Opened ${String(live.viewCount)} times.`}
            </Text>
            <Button
              size="sm"
              variant="danger"
              loading={busy === 'revoke'}
              onPress={() => void revoke()}
              testID="share-date-revoke"
            >
              Turn off link
            </Button>
          </View>
        )}

        {rows.map((row, index) => (
          // oxlint-disable-next-line react/no-array-index-key -- rows have no identity but their place
          <View key={index} style={{ flexDirection: 'row', gap: theme.space[2] }}>
            <View style={{ flex: 1 }}>
              <Input
                label="Name"
                value={row.name}
                onChangeText={(name) =>
                  setRows((previous) =>
                    previous.map((entry, at) => (at === index ? { ...entry, name } : entry)),
                  )
                }
              />
            </View>
            <View style={{ flex: 1 }}>
              <Input
                label="Email or phone"
                value={row.value}
                autoCapitalize="none"
                onChangeText={(value) =>
                  setRows((previous) =>
                    previous.map((entry, at) => (at === index ? { ...entry, value } : entry)),
                  )
                }
              />
            </View>
          </View>
        ))}
        <Button
          size="sm"
          variant="ghost"
          onPress={() => setRows((previous) => [...previous, { name: '', value: '' }])}
        >
          Add a contact
        </Button>

        {message === null ? null : (
          <Text
            accessibilityLiveRegion="polite"
            style={{ ...theme.type.caption, color: theme.colors.foregroundMuted }}
          >
            {message}
          </Text>
        )}
        <Button
          variant="uv"
          iconLeft={<Icon name="share-2" />}
          loading={busy === 'create'}
          onPress={() => void create()}
          testID="share-date-create"
        >
          {live === null ? 'Create a link and share it' : 'Replace the link and share it'}
        </Button>
      </View>
    </GlassSurface>
  );
}
