import { Redirect, useUnstableGlobalHref } from 'expo-router';

/** Sends someone who is not signed in to the sign-in screen, and from there back to the screen they came for. */
export function SignInFirst({ signedOut }: { signedOut: boolean }) {
  const next = useUnstableGlobalHref();
  // Whoever signs in after someone signed out here may be another person: they start from the beginning.
  return <Redirect href={signedOut ? '/sign-in' : { pathname: '/sign-in', params: { next } }} />;
}
