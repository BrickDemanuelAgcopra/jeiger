/**
 * Choosing a doubles partner on the phone (TASK-244g · `TRN-4`; TASK-244i).
 *
 * Two ways to name a partner, as the API takes them: **a friend, by account**
 * (`partnerUserId`) — the person's friends, the one list of accounts the phone
 * may show, each named through their public profile as the cosmetic gift
 * screen does (`app/games/gift/[itemId].tsx`) — or, since TASK-244i, **anybody
 * by email** (`partnerEmail`, PRD §12 q1366): the API seals the address and
 * emails them a single-use link they claim once signed in. A refused friends
 * list says that choosing a friend needs friends, and leaves email open.
 *
 * The address is checked here only for its shape (`looksLikeEmail`), so a typo
 * is caught before the send; whether the partner may be entered stays the
 * API's answer (`partner_invalid`).
 */

import { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { TOURNAMENT_PARTNER_EMAIL_MAX } from '@jeiger/contracts';
import { Button, Input, Radio, useTheme } from '@jeiger/ui-native';

import { Loading } from '@/components/Screen';
import { publicProfile } from '@/lib/api/profile';
import { friends } from '@/lib/api/social';
import type { TournamentPartner } from '@/lib/api/tournaments';
import type { TournamentCopy } from '@/lib/tournament-copy';

interface Choice {
  readonly userId: string;
  readonly name: string;
}

type Mode = 'friend' | 'email';

/** One `@`, something either side, a dot in the domain, no spaces — the shape, nothing more. */
export function looksLikeEmail(value: string): boolean {
  const trimmed = value.trim();
  return (
    trimmed.length <= TOURNAMENT_PARTNER_EMAIL_MAX && /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(trimmed)
  );
}

export function PartnerPicker({
  value,
  onChange,
  copy,
  testID,
}: {
  readonly value: TournamentPartner | null;
  /** `null` while what is typed is not yet an address. */
  readonly onChange: (partner: TournamentPartner | null) => void;
  readonly copy: TournamentCopy;
  readonly testID: string;
}): React.JSX.Element {
  const theme = useTheme();
  const [mode, setMode] = useState<Mode>(value?.kind === 'email' ? 'email' : 'friend');
  const [email, setEmail] = useState(value?.kind === 'email' ? value.email : '');
  const [choices, setChoices] = useState<readonly Choice[] | null | undefined>(undefined);

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const list = await friends();
        const named = await Promise.all(
          list.items.map(async (row) => ({
            userId: row.userId,
            name:
              (await publicProfile(row.userId).catch(() => null))?.displayName?.trim() ||
              copy.unnamed,
          })),
        );
        if (live) setChoices(named);
      } catch {
        if (live) setChoices(null);
      }
    })();
    return () => {
      live = false;
    };
  }, [copy]);

  const choose = (next: Mode): void => {
    setMode(next);
    onChange(
      next === 'email' && looksLikeEmail(email) ? { kind: 'email', email: email.trim() } : null,
    );
  };

  const caption = { ...theme.type.bodySm, color: theme.colors.foregroundMuted };
  let friendPart: React.ReactNode;
  if (choices === undefined) friendPart = <Loading testID={`${testID}-loading`} />;
  else if (choices === null) {
    friendPart = (
      <Text style={caption} testID={`${testID}-off`}>
        {copy.friendsOff}
      </Text>
    );
  } else if (choices.length === 0) {
    friendPart = (
      <Text style={caption} testID={`${testID}-none`}>
        {copy.noFriends}
      </Text>
    );
  } else {
    friendPart = (
      <Radio
        label={copy.choosePartner}
        options={choices.map((choice) => ({ value: choice.userId, label: choice.name }))}
        {...(value?.kind === 'account' ? { value: value.userId } : {})}
        onChange={(userId: string) => onChange({ kind: 'account', userId })}
        testID={testID}
      />
    );
  }

  const typed = email.trim();
  return (
    <View style={{ gap: theme.space[2] }}>
      <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', gap: theme.space[2] }}>
        <Button
          size="sm"
          variant={mode === 'friend' ? 'primary' : 'secondary'}
          onPress={() => choose('friend')}
          testID={`${testID}-by-friend`}
        >
          {copy.partnerByFriend}
        </Button>
        <Button
          size="sm"
          variant={mode === 'email' ? 'primary' : 'secondary'}
          onPress={() => choose('email')}
          testID={`${testID}-by-email`}
        >
          {copy.partnerByEmail}
        </Button>
      </View>
      {mode === 'friend' ? (
        friendPart
      ) : (
        <Input
          label={copy.partnerEmailLabel}
          hint={copy.partnerEmailHint}
          {...(typed.length > 0 && !looksLikeEmail(typed)
            ? { error: copy.partnerEmailInvalid }
            : {})}
          value={email}
          onChangeText={(text: string) => {
            setEmail(text);
            onChange(looksLikeEmail(text) ? { kind: 'email', email: text.trim() } : null);
          }}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="email-address"
          textContentType="emailAddress"
          maxLength={TOURNAMENT_PARTNER_EMAIL_MAX}
          testID={`${testID}-email`}
        />
      )}
    </View>
  );
}
