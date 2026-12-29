import type { ErrorBoundaryProps } from 'expo-router';
import { Text } from 'react-native';
import { useTheme } from '@/lib/theme';
import { Button, Centered } from './ui';

/** What someone sees in place of the app when a screen broke. Trying again starts the app over, at its first screen. */
export function Failure({ retry }: ErrorBoundaryProps) {
  const { color, type } = useTheme();
  return (
    <Centered title="Something went wrong">
      <Text style={{ ...type.body, color: color.text }}>
        This screen could not be shown. If trying again does not help, close the app and open it once more.
      </Text>
      <Button label="Try again" onPress={() => void retry()} />
    </Centered>
  );
}
