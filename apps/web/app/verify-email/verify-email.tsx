'use client';

import { CircleCheck } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AccountPage, TextLink, useLinkToken } from '@/components/account';
import { api, errorMessage } from '@/lib/api';
import { Button, ErrorNote, Loading } from '../ui';

type State = { step: 'checking' } | { step: 'done' } | { step: 'dead' | 'failed'; message: string };

export function VerifyEmail() {
  const [token] = useLinkToken('verify-email');
  const [state, setState] = useState<State>({ step: 'checking' });

  const confirm = useCallback(async (token: string) => {
    setState({ step: 'checking' });
    try {
      const { error, response } = await api.POST('/v1/auth/verify-email', { body: { token } });
      if (response.ok) setState({ step: 'done' });
      else setState({ step: response.status === 404 ? 'dead' : 'failed', message: errorMessage(error, 'Could not confirm your email address.') });
    } catch {
      setState({ step: 'failed', message: 'Could not reach the server. Check your connection and try again.' });
    }
  }, []);

  // Once per visit, also when React runs effects twice in development.
  const started = useRef(false);
  useEffect(() => {
    if (token === undefined || started.current) return;
    started.current = true;
    if (token) void confirm(token);
    else setState({ step: 'dead', message: 'This link is not complete. Open the link in the email again.' });
  }, [token, confirm]);

  return (
    <AccountPage title="Confirm your email">
      <div className="space-y-4 text-sm">
        {state.step === 'checking' && <Loading label="Confirming…" />}
        {state.step === 'done' && (
          <>
            <p role="status" className="flex items-center gap-2 font-semibold text-success">
              <CircleCheck aria-hidden size={20} strokeWidth={1.75} />
              Your email address is confirmed.
            </p>
            <TextLink href="/">Go to OpenJim</TextLink>
          </>
        )}
        {state.step === 'dead' && (
          <>
            <ErrorNote>{state.message}</ErrorNote>
            <TextLink href="/">Go to OpenJim</TextLink>
          </>
        )}
        {state.step === 'failed' && (
          <>
            <ErrorNote>{state.message}</ErrorNote>
            <Button onClick={() => void confirm(token!)}>Try again</Button>
          </>
        )}
      </div>
    </AccountPage>
  );
}
