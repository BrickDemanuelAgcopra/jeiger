/**
 * `/events/:eventId/rsvp?t=…` on the phone — a Meetup invitation's link,
 * opened by Android's verified app links (TASK-174 · PRD §12 q1282).
 *
 * The phone has no Meetup RSVP screen yet, and the link's token belongs in the
 * browser, which keeps it as the page's guest pass. So the link is handed
 * back: opened in the in-app browser exactly as it arrived (a Custom Tab
 * loads it rather than dispatching it back here), and this screen gives way
 * to the event. Nothing is stored; the token is never read beyond its shape.
 * iOS never routes it here — the association file excludes it.
 */

import { useEffect } from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { IdSchema } from '@jeiger/contracts';

import { Loading, Screen } from '@/components/Screen';
import { INVITATION_TOKEN, invitationLinkOf } from '@/lib/meetup-links';

export default function MeetupInvitationLinkScreen(): React.JSX.Element {
  const { eventId, t } = useLocalSearchParams<{ eventId: string; t?: string }>();

  useEffect(() => {
    if (!IdSchema.safeParse(eventId).success) {
      router.replace('/');
      return;
    }
    const open = async (): Promise<void> => {
      if (typeof t === 'string' && INVITATION_TOKEN.test(t)) {
        await WebBrowser.openBrowserAsync(invitationLinkOf(eventId, t));
      }
      router.replace(`/events/${eventId}`);
    };
    void open();
  }, [eventId, t]);

  return (
    <Screen>
      <Loading />
    </Screen>
  );
}
