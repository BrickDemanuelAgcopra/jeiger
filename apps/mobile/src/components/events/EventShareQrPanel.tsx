/**
 * An event's share QR on the phone (TASK-174 · `EVT-13`; PRD §12 q1282): the
 * code of the event's public link — never a token — drawn here, the link
 * shared from the share sheet, and the PNG and SVG the web draws opened in
 * the browser, where they download.
 */

import { Share, Text, View } from 'react-native';
import * as WebBrowser from 'expo-web-browser';
import { Button, qrCode, useTheme } from '@jeiger/ui-native';

import { CodeQr } from '../CodeQr';
import { siteBaseUrl } from '@/lib/env';

export function eventShareUrl(eventId: string, site: string = siteBaseUrl()): string {
  return `${site}/events/${encodeURIComponent(eventId)}`;
}

export function EventShareQrPanel({ eventId }: { readonly eventId: string }): React.JSX.Element {
  const theme = useTheme();
  const url = eventShareUrl(eventId);
  const file = (format: 'png' | 'svg'): string =>
    `${siteBaseUrl()}/api/events/${encodeURIComponent(eventId)}/qr.${format}`;
  return (
    <View testID="event-share-qr" style={{ gap: theme.space[3], alignItems: 'flex-start' }}>
      <Text style={{ ...theme.type.title, color: theme.colors.foreground }}>Share this event</Text>
      {/* The quiet zone a scanner needs, white whatever the theme (ISO/IEC 18004). */}
      <View
        style={{
          backgroundColor: qrCode.light,
          padding: theme.space[3],
          borderRadius: theme.radius.md,
        }}
      >
        <CodeQr
          value={url}
          label="QR code of this event’s link"
          size={160}
          testID="event-share-qr-code"
        />
      </View>
      <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
        Scan to open this event. The code holds only its public link.
      </Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}>
        <Button
          testID="event-share-link"
          variant="secondary"
          size="sm"
          onPress={() => void Share.share({ message: url, url })}
        >
          Share link
        </Button>
        <Button
          testID="event-share-qr-png"
          variant="secondary"
          size="sm"
          onPress={() => void WebBrowser.openBrowserAsync(file('png'))}
        >
          Save QR (PNG)
        </Button>
        <Button
          testID="event-share-qr-svg"
          variant="secondary"
          size="sm"
          onPress={() => void WebBrowser.openBrowserAsync(file('svg'))}
        >
          Save QR (SVG)
        </Button>
      </View>
    </View>
  );
}
