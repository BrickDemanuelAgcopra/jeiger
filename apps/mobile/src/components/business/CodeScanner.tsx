/**
 * Read one QR code with the camera (TASK-312 · `HOME-5`).
 *
 * `onBarcodeScanned` fires many times a second, so a ref, not state, is what
 * lets exactly one code through. `accepts` is asked first: a poster in frame is
 * not an error. The caller decides what the code means; nothing is sent here.
 */

import { useRef, useState } from 'react';
import { View } from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { Button, useTheme } from '@jeiger/ui-native';

import { Notice } from '@/components/business/parts';

export function CodeScanner({
  label,
  accepts,
  onCode,
  testID,
}: {
  readonly label: string;
  readonly accepts: (data: string) => boolean;
  readonly onCode: (data: string) => void;
  readonly testID: string;
}) {
  const theme = useTheme();
  const [permission, requestPermission] = useCameraPermissions();
  const [open, setOpen] = useState(false);
  const [refused, setRefused] = useState(false);
  const armed = useRef(false);

  const start = async (): Promise<void> => {
    const granted = permission?.granted === true || (await requestPermission()).granted;
    setRefused(!granted);
    armed.current = granted;
    setOpen(granted);
  };

  if (open) {
    return (
      <View style={{ gap: theme.space[2] }}>
        <CameraView
          facing="back"
          barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
          onBarcodeScanned={({ data }) => {
            if (!armed.current || !accepts(data)) return;
            armed.current = false;
            setOpen(false);
            onCode(data);
          }}
          style={{ width: '100%', aspectRatio: 1, borderRadius: theme.radius.card }}
          testID={`${testID}-camera`}
        />
        <Button variant="ghost" onPress={() => setOpen(false)} testID={`${testID}-close`}>
          Close the camera
        </Button>
      </View>
    );
  }
  return (
    <View style={{ gap: theme.space[2] }}>
      <Button variant="secondary" onPress={() => void start()} testID={testID}>
        {label}
      </Button>
      <Notice
        message={
          refused
            ? 'The camera could not be used. Allow it in your phone’s settings, or type the code.'
            : null
        }
        testID={`${testID}-refused`}
      />
    </View>
  );
}
