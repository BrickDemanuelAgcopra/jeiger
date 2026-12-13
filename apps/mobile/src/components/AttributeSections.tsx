/**
 * "Services offered" and "Amenities and more" on the phone's listing —
 * TASK-291 (`TAX-3`, `BIZ-2`, PRD §12 q1499).
 *
 * Draws what `listingAttributeSections` (contracts) decided, the lines the web
 * draws: a service list as one line of labels, each amenity family as a
 * heading over its lines, yes/no in the web's English words (the phone has no
 * message catalogue). The labels are the catalogue's.
 */

import { Text, View } from 'react-native';
import type { ListingAttributeLine, ListingAttributeSections } from '@jeiger/contracts';
import { GlassSurface, useTheme } from '@jeiger/ui-native';

function answerText(line: ListingAttributeLine): string {
  switch (line.answer.kind) {
    case 'yes':
      return 'Yes';
    case 'no':
      return 'No';
    case 'values':
      return line.answer.values.join(', ');
  }
}

export function AttributeSections({
  sections,
}: {
  readonly sections: ListingAttributeSections;
}): React.JSX.Element | null {
  const theme = useTheme();
  const { amenities, services } = sections;
  if (amenities.length === 0 && services.length === 0) return null;

  const heading = { ...theme.type.label, color: theme.colors.foreground };
  const caption = { ...theme.type.caption, color: theme.colors.foregroundSubtle };
  const body = { ...theme.type.bodySm, color: theme.colors.foreground };
  const muted = { ...theme.type.bodySm, color: theme.colors.foregroundMuted };

  return (
    <>
      {services.length === 0 ? null : (
        <GlassSurface testID="biz-services-offered">
          <View style={{ gap: theme.space[2] }}>
            <Text style={heading} accessibilityRole="header">
              Services offered
            </Text>
            {services.map((line) => (
              <View key={line.key} style={{ gap: theme.space[1] }}>
                {services.length > 1 ? <Text style={caption}>{line.label}</Text> : null}
                <Text style={body}>{answerText(line)}</Text>
              </View>
            ))}
          </View>
        </GlassSurface>
      )}

      {amenities.length === 0 ? null : (
        <GlassSurface testID="biz-amenities">
          <View style={{ gap: theme.space[3] }}>
            <Text style={heading} accessibilityRole="header">
              Amenities and more
            </Text>
            {amenities.map((section) => (
              <View key={section.key} style={{ gap: theme.space[1] }}>
                <Text style={caption}>{section.label}</Text>
                {section.lines.map((line) => (
                  <View
                    key={line.key}
                    style={{
                      flexDirection: 'row',
                      justifyContent: 'space-between',
                      gap: theme.space[3],
                    }}
                    testID={`biz-attribute-${line.key}`}
                  >
                    <Text style={[body, { flexShrink: 1 }]}>{line.label}</Text>
                    <Text style={[muted, { flexShrink: 1, textAlign: 'right' }]}>
                      {answerText(line)}
                    </Text>
                  </View>
                ))}
              </View>
            ))}
          </View>
        </GlassSurface>
      )}
    </>
  );
}
