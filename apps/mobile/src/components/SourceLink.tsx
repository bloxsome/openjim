import { Linking } from 'react-native';
import { Button } from '@/components/ui';
import { API_URL } from '@/lib/session';

/** The license gives everyone who uses this installation its source. The server knows where that is. */
export const SourceLink = () => <Button label="Source code" variant="link" onPress={() => void Linking.openURL(`${API_URL}/v1/source`)} />;
