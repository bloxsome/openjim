import { useRouter } from 'expo-router';
import { Button } from './ui';

/** Beside every button to sign out where someone can be stuck, so that nobody has to sign a waiver or join a gym to leave. */
export function DeleteAccountLink() {
  const router = useRouter();
  return <Button label="Delete my account" variant="link" onPress={() => router.push('/delete-account')} />;
}
