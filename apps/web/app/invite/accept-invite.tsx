'use client';

import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { AccountHint, AccountPage, TextLink, useLinkToken } from '@/components/account';
import { api, errorMessage, type StaffInviteLookup } from '@/lib/api';
import { text } from '@/lib/format';
import { ORG_STORAGE_KEY } from '@/lib/session';
import { Details, ErrorNote, Field, Form, LoadError, Loading, Notice } from '../ui';

type State = { step: 'loading' } | { step: 'dead' | 'failed'; message: string } | { step: 'ready'; invite: StaffInviteLookup; signedInAs: string | undefined };

export function AcceptInvite() {
  const router = useRouter();
  const [token, forget] = useLinkToken('invite');
  const [state, setState] = useState<State>({ step: 'loading' });

  const look = useCallback(async (token: string) => {
    setState({ step: 'loading' });
    try {
      const [{ data, error, response }, me] = await Promise.all([api.POST('/v1/public/invites/lookup', { body: { token } }), api.GET('/v1/me')]);
      if (data) setState({ step: 'ready', invite: data, signedInAs: me.data?.user.email });
      else setState({ step: response.status === 404 ? 'dead' : 'failed', message: errorMessage(error, 'Could not look up this invite.') });
    } catch {
      setState({ step: 'failed', message: 'Could not reach the server. Check your connection and try again.' });
    }
  }, []);

  useEffect(() => {
    if (token) void look(token);
    else if (token === '') setState({ step: 'dead', message: 'This link is not complete. Open the link you were given again.' });
  }, [token, look]);

  if (state.step === 'dead') {
    return (
      <AccountPage title="This invite does not work">
        <div className="space-y-3 text-sm">
          <ErrorNote>{state.message}</ErrorNote>
          <p className="text-muted">
            Already accepted it? <TextLink href="/login">Sign in</TextLink>
          </p>
        </div>
      </AccountPage>
    );
  }
  if (state.step !== 'ready') {
    return (
      <AccountPage title="Staff invite">
        {state.step === 'loading' ? <Loading /> : <LoadError error={state.message} onRetry={() => void look(token!)} />}
      </AccountPage>
    );
  }

  const { invite, signedInAs } = state;
  const other = signedInAs !== undefined && signedInAs.toLowerCase() !== invite.email.toLowerCase();
  return (
    <AccountPage title={`Join the staff of ${invite.orgName}`}>
      <div className="space-y-5">
        <Details
          items={[
            ['Role', invite.roleName],
            ['Email', invite.email],
          ]}
        />
        {other && (
          <Notice tone="warning">
            You are signed in as {signedInAs}. This invite is for {invite.email}: accepting it signs you in with that account instead.
          </Notice>
        )}
        <Form
          submit="Accept and sign in"
          busy="Accepting…"
          onSubmit={async (form) => {
            const password = String(form.get('password') ?? '');
            if (!invite.hasAccount && password.length < 10) return 'Choose a password of at least 10 characters.';
            const name = text(form, 'name');
            if (!invite.hasAccount && !name) return 'Enter your name.';
            const { data, error, response } = await api.POST('/v1/public/invites/accept', { body: { token: token!, password, ...(name ? { name } : {}) } });
            if (response.status === 404) {
              forget();
              setState({ step: 'dead', message: errorMessage(error) });
              return;
            }
            if (!data) return errorMessage(error, 'Could not accept the invite');
            forget();
            // Open the gym they were invited to, not another one they work at.
            const named = data.memberships.filter((m) => m.org.name === invite.orgName);
            const gym = named.find((m) => m.role.name === invite.roleName) ?? named[0];
            if (gym) window.localStorage.setItem(ORG_STORAGE_KEY, gym.org.id);
            router.replace('/');
          }}
        >
          <AccountHint email={invite.email} />
          {invite.hasAccount ? (
            <>
              <Field
                label="Password"
                name="password"
                type="password"
                autoComplete="current-password"
                required
                maxLength={200}
                hint={`${invite.email} already has an OpenJim account. Enter its password.`}
              />
              <p className="text-sm">
                <TextLink href="/forgot-password">Forgot password?</TextLink>{' '}
                <span className="text-muted">Choose a new one, then open this invite again.</span>
              </p>
            </>
          ) : (
            <>
              <Field label="Your name" name="name" required maxLength={120} autoComplete="name" defaultValue={invite.name} />
              <Field
                label="Choose a password"
                name="password"
                type="password"
                autoComplete="new-password"
                required
                minLength={10}
                maxLength={200}
                hint="10 characters or more. You sign in with your email and this password."
              />
            </>
          )}
        </Form>
      </div>
    </AccountPage>
  );
}
