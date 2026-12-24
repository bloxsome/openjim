import { useEffect, useState } from 'react';
import { useSession } from './session';

/** Whether someone has been signed in since this screen opened. */
export function useWasSignedIn(): boolean {
  const { me } = useSession();
  const [was, setWas] = useState(false);
  useEffect(() => {
    if (me) setWas(true);
  }, [me]);
  return was;
}
