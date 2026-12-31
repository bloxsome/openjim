'use client';

import Link from 'next/link';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { api, failure } from '@/lib/api';
import { Card, Loading } from '@/app/ui';
import { AuthFrame } from './auth-frame';

/** Ends the session. Returns what to tell someone whose session goes on, as the next person at this computer would have it. */
export async function endSession(): Promise<string | undefined> {
  const result = await api.POST('/v1/auth/logout').catch(() => undefined);
  // 401: it had already ended.
  if (result?.response.ok || result?.response.status === 401) return;
  return 'Could not reach the server to sign you out. You are still signed in on this computer.';
}

/** The narrow page around signing in, resetting a password and the like. */
export function AccountPage({ title, children, below }: { title: string; children: ReactNode; below?: ReactNode }) {
  return (
    <AuthFrame title={title} below={below}>
      <Card>{children}</Card>
    </AuthFrame>
  );
}

export const TextLink = ({ href, children }: { href: string; children: ReactNode }) => (
  <Link href={href} className="font-semibold text-brand-ink underline">
    {children}
  </Link>
);

/** What stands in for the pages until it is known who is signed in. The page's HTML has the browser ask for that already, while it still loads the scripts. */
export const LoadingAccount = () => (
  <main className="p-8">
    <link rel="preload" as="fetch" href="/v1/me" crossOrigin="use-credentials" />
    <Loading />
  </main>
);

/** Tells password managers which account the password on this page belongs to. */
export const AccountHint = ({ email }: { email: string }) => <input type="text" name="username" autoComplete="username" value={email} readOnly hidden />;

/** Where an account goes after signing in: the staff console, or the member page if that is all it has. */
export const homeOf = (account: { memberships: unknown[]; memberOf: unknown[] }) => (account.memberships.length === 0 && account.memberOf.length > 0 ? '/member' : '/');

/**
 * The secret in an emailed link. It leaves the address bar (and so the
 * browser history and screenshots) as soon as it is read, and stays in this
 * tab's storage so that a reload still works. Undefined until read, empty
 * when there is none.
 */
export function useLinkToken(page: string): [token: string | undefined, forget: () => void] {
  const [token, setToken] = useState<string>();
  const key = `openjim.link.${page}`;
  useEffect(() => {
    const { search, pathname } = window.location;
    const given = new URLSearchParams(search).get('token');
    let kept: string | null = null;
    try {
      if (given) sessionStorage.setItem(key, given);
      kept = sessionStorage.getItem(key);
    } catch {
      // Storage is switched off: the link still works, a reload does not.
    }
    setToken(given ?? kept ?? '');
    // A moment later, because the router starts to follow replaceState only after this effect; before that it would put the old address back.
    if (given) {
      setTimeout(() => {
        if (window.location.pathname === pathname) window.history.replaceState(null, '', pathname);
      }, 0);
    }
  }, [key]);
  return [
    token,
    () => {
      try {
        sessionStorage.removeItem(key);
      } catch {
        // Nothing was kept.
      }
    },
  ];
}

/** Asks someone who is signed in to confirm their address. Goes away by itself once they have, also when they did so in another tab. */
export function ConfirmEmailNotice({ email, onConfirmed }: { email: string; onConfirmed: () => void }) {
  const [state, setState] = useState<'idle' | 'sending' | 'sent'>('idle');
  const [error, setError] = useState<string>();
  const confirmed = useRef(onConfirmed);
  confirmed.current = onConfirmed;

  useEffect(() => {
    const check = async () => {
      const { data } = await api.GET('/v1/me').catch(() => ({ data: undefined }));
      if (data?.emailVerified) confirmed.current();
    };
    const onFocus = () => void check();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, []);

  async function resend() {
    setState('sending');
    setError(undefined);
    const result = await api.POST('/v1/auth/resend-verification').catch(() => undefined);
    const message = result ? failure(result, 'Could not send the link') : 'Could not reach the server. Try again.';
    setError(message);
    setState(message ? 'idle' : 'sent');
  }

  return (
    <aside aria-label="Confirm your email" className="mb-5 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-warning/35 bg-warning-soft px-3 py-2 text-sm">
      <p role="status" className="min-w-0 break-words">
        {state === 'sent' ? (
          <>A new link is on its way to {email}. Earlier links no longer work.</>
        ) : (
          <>
            <span className="font-semibold">Confirm your email:</span> open the link we sent to {email}.
          </>
        )}
      </p>
      {state !== 'sent' && (
        <button type="button" disabled={state === 'sending'} onClick={() => void resend()} className="font-semibold text-brand-ink underline disabled:opacity-50 coarse:py-2">
          {state === 'sending' ? 'Sending…' : 'Send the link again'}
        </button>
      )}
      {error && (
        <span role="alert" className="text-danger">
          {error}
        </span>
      )}
    </aside>
  );
}
