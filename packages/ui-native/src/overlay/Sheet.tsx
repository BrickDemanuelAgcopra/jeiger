import type { ReactNode } from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

import { useTheme } from '../ThemeProvider';

export interface SheetProps {
  open: boolean;
  onClose?: () => void;
  title?: string;
  description?: string;
  children?: ReactNode;
  footer?: ReactNode;
  /** Centre it as a dialog instead of raising it from the bottom edge. */
  centered?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

/**
 * The native equivalent of the web `Dialog`: a bottom sheet by default, a
 * centred dialog with `centered`.
 *
 * A bottom sheet is the default because that is where a modal belongs on a
 * phone — within thumb reach, and dismissible by the gesture people already
 * expect. The body scrolls while the header and footer stay pinned, so a long
 * form never buries its own submit button.
 *
 * Three routes out, because a modal with one is a trap:
 *
 * - Tapping the scrim. That is a **gesture**, so the scrim is kept out of the
 *   accessibility tree — `accessibilityViewIsModal` on the panel already makes
 *   everything outside it inert, so an exposed scrim would be announced and
 *   then be unreachable anyway.
 * - Android's back button, through `onRequestClose`.
 * - The `escape` accessibility action on the panel, which is what VoiceOver's
 *   two-finger scrub and TalkBack's back gesture invoke. Without it a
 *   screen-reader user has no way out of a sheet whose only other exit is a
 *   scrim they cannot reach.
 *
 * The grab handle is hidden from the accessibility tree: it is a texture that
 * hints at the swipe, not a control.
 */
export function Sheet({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  centered,
  style,
  testID,
}: SheetProps) {
  const theme = useTheme();

  return (
    <Modal
      visible={open}
      transparent
      animationType={centered ? 'fade' : 'slide'}
      onRequestClose={onClose}
      statusBarTranslucent
    >
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={{
          flex: 1,
          justifyContent: centered ? 'center' : 'flex-end',
          padding: centered ? theme.space[6] : 0,
        }}
      >
        <Pressable
          testID={testID ? `${testID}-scrim` : undefined}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          onPress={onClose}
          style={{
            position: 'absolute',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            backgroundColor: theme.colors.overlay,
          }}
        />

        <View
          testID={testID}
          accessibilityViewIsModal
          accessibilityLabel={title}
          accessibilityActions={[{ name: 'escape', label: 'Close' }]}
          onAccessibilityAction={(event) => {
            if (event.nativeEvent.actionName === 'escape') onClose?.();
          }}
          style={[
            {
              backgroundColor: theme.colors.surface,
              borderRadius: centered ? theme.radius.xl : 0,
              borderTopLeftRadius: theme.radius.sheet,
              borderTopRightRadius: theme.radius.sheet,
              borderWidth: 1,
              borderColor: theme.colors.border,
              maxHeight: '88%',
              padding: theme.space[6],
              paddingBottom: centered ? theme.space[6] : theme.space[10],
              gap: theme.space[4],
            },
            theme.shadows.float,
            style,
          ]}
        >
          {centered ? null : (
            <View
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              style={{
                width: theme.space[10],
                height: theme.space[1],
                borderRadius: theme.space[1] / 2,
                backgroundColor: theme.colors.borderStrong,
                alignSelf: 'center',
                marginTop: -theme.space[2],
              }}
            />
          )}

          {title || description ? (
            <View style={{ gap: theme.space[2] - theme.space[1] / 2 }}>
              {title ? (
                <Text
                  accessibilityRole="header"
                  style={{ ...theme.type.h3, color: theme.colors.foreground }}
                >
                  {title}
                </Text>
              ) : null}
              {description ? (
                <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
                  {description}
                </Text>
              ) : null}
            </View>
          ) : null}

          <ScrollView
            bounces={false}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ gap: theme.space[4] }}
          >
            {children}
          </ScrollView>

          {footer ? (
            <View
              style={{
                flexDirection: 'row',
                gap: theme.space[2],
                justifyContent: 'flex-end',
                flexWrap: 'wrap',
              }}
            >
              {footer}
            </View>
          ) : null}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}
