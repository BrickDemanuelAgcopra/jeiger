/**
 * A bearer code, drawn (P86c's encoder, generalised at P87f).
 *
 * The same drawing the web does, from the same encoder and the same pure path
 * function in `@jeiger/contracts` — `react-native-svg`'s `<Path d>` takes the
 * DOM's syntax, so one arithmetic serves both and a second copy could only
 * ever disagree with the first (the P56 rule).
 *
 * The QR carries the **bare token** and nothing else, for the reason
 * `ATTENDEE_QR_ECC` states: a URL would put a bearer credential in whatever
 * the phone opened it with, and a bare 43-character string is inert to every
 * scanner but JEIGER's own.
 *
 * ## `label` is required, because the drawing is the same and the credential is not
 *
 * Its callers carry different things: an
 * attendance token an organizer scans at a door (`RSVP-3`), an Instant Match
 * dating code another attendee scans (`EVT-10`) and a gift's redeem code a
 * business scans at its counter (`HOME-5`). Confusing the two would
 * let an attendee check another attendee in, so the *drawing* is shared and
 * every caller has to say out loud which credential it is showing. There is no
 * default.
 *
 * The token is announced to a screen reader as the characters beneath it
 * rather than through the image, because a QR is not describable and every
 * scanner here takes a typed code too.
 */

import { View } from 'react-native';
import Svg, { Path, Rect } from 'react-native-svg';
import { qrCode } from '@jeiger/ui-native';
import { ATTENDEE_QR_BORDER, ATTENDEE_QR_ECC, qrPathData } from '@jeiger/contracts';
import { encode } from 'uqr';

export function CodeQr({
  value,
  label,
  size = 240,
  testID,
}: {
  readonly value: string;
  /** What this code is, for the screen reader. Required — see the header. */
  readonly label: string;
  readonly size?: number;
  readonly testID?: string;
}): React.JSX.Element {
  const encoded = encode(value, { ecc: ATTENDEE_QR_ECC, border: ATTENDEE_QR_BORDER });
  const path = qrPathData(encoded.data);

  return (
    <View testID={testID} accessible accessibilityRole="image" accessibilityLabel={label}>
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
