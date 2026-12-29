import { newReadings } from '@openjim/checkin-code/reading';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { useEffect, useRef, useState } from 'react';
import { Linking, View } from 'react-native';
import { makeStyles } from '@/lib/theme';
import { Button, Loading, Notice } from './ui';

export interface ScannerProps {
  /** Gets the text of each code once for as long as it is held up. */
  onRead: (value: string) => void;
  /** Off while a code is being looked up. */
  active: boolean;
}

/** What the camera sees, read for codes. The phone asks whether the app may use the camera when this first appears, and not before. */
export function Scanner({ onRead, active }: ScannerProps) {
  const styles = useStyles();
  const [permission, ask] = useCameraPermissions();
  const [broken, setBroken] = useState(false);
  const [isNew] = useState(newReadings);
  const asked = useRef(false);
  const undecided = permission !== null && !permission.granted && permission.canAskAgain;

  useEffect(() => {
    if (!undecided || asked.current) return;
    asked.current = true;
    void ask().catch(() => setBroken(true));
  }, [undecided, ask]);

  if (broken) return <Notice>The camera could not be started. Type the code instead.</Notice>;
  if (!permission) return <Loading label="Starting the camera…" />;
  if (!permission.granted) {
    return (
      <Notice
        action={
          permission.canAskAgain ? (
            <Button label="Allow the camera" variant="secondary" onPress={() => void ask().catch(() => setBroken(true))} />
          ) : (
            <Button label="Open settings" variant="secondary" onPress={() => void Linking.openSettings()} />
          )
        }
      >
        The app may not use the camera. Allow it to scan codes, or type the code instead.
      </Notice>
    );
  }
  return (
    <View style={styles.frame}>
      <CameraView
        style={styles.camera}
        facing="back"
        barcodeScannerSettings={{ barcodeTypes: ['qr', 'code128', 'code39', 'ean13'] }}
        onBarcodeScanned={active ? ({ data }) => data && isNew(data) && onRead(data) : undefined}
        onMountError={() => setBroken(true)}
      />
    </View>
  );
}

const useStyles = makeStyles(({ color, radius }) => ({
  frame: { width: '100%', aspectRatio: 4 / 3, borderRadius: radius.md, overflow: 'hidden', backgroundColor: color.surfaceSunken },
  camera: { flex: 1 },
}));
