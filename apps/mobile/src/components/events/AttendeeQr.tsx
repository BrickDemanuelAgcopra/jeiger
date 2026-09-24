/**
 * The attendee's code, drawn (`RSVP-3`; P86c · TASK-086c; ADR-103 §6).
 *
 * The same code the web draws, from the same encoder and the same pure path
 * function in `@jeiger/contracts` — `react-native-svg`'s `<Path d>` takes the
 * DOM's syntax, so one arithmetic serves both and a second copy could only
 * ever disagree with the first at a door (the P56 rule).
 *
 * The QR carries the **bare token** and nothing else, for the reason
 * `ATTENDEE_QR_ECC` states: a URL would put a bearer credential in whatever
 * the phone opened it with, and a bare 43-character string is inert to every
 * scanner but the organizer's.
 *
 * The token is announced to a screen reader as the characters beneath it
 * rather than through the image, because a QR is not describable and the door
 * takes a typed code either way.
 */

import { View } from 'react-native';
import Svg, { Path, Rect } from 'react-native-svg';
import { qrCode } from '@jeiger/ui-native';
import { ATTENDEE_QR_BORDER, ATTENDEE_QR_ECC, qrPathData } from '@jeiger/contracts';
import { encode } from 'uqr';

export function AttendeeQr({
  value,
  size = 240,
  testID,
}: {
  readonly value: string;
  readonly size?: number;
  readonly testID?: string;
}): React.JSX.Element {
  const encoded = encode(value, { ecc: ATTENDEE_QR_ECC, border: ATTENDEE_QR_BORDER });
  const path = qrPathData(encoded.data);

  return (
    <View
      testID={testID}
      accessible
      accessibilityRole="image"
      accessibilityLabel="Your check-in code as a QR code"
    >
      <Svg width={size} height={size} viewBox={`0 0 ${encoded.size} ${encoded.size}`}>
        {/*
         * An explicit white field rather than a transparent one: a dark-mode
         * background behind a dark path is a code no scanner reads, and the
         * quiet zone is the padding this view sits in.
         */}
        <Rect x={0} y={0} width={encoded.size} height={encoded.size} fill={qrCode.light} />
        <Path d={path} fill={qrCode.dark} />
      </Svg>
    </View>
  );
}
