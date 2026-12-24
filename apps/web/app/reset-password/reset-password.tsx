'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { AccountPage, homeOf, TextLink, useLinkToken } from '@/components/account';
import { api, errorMessage } from '@/lib/api';
import { ErrorNote, Field, Form, Loading } from '../ui';

export function ResetPassword() {
  const router = useRouter();
  const [token, forget] = useLinkToken('reset-password');
  const [dead, setDead] = useState<string>();
  const problem = dead ?? (token === '' ? 'This link is not complete. Open the link in the email again, or ask for a new one.' : undefined);

  return (
    <AccountPage title="Choose a new password" below={<TextLink href="/login">Back to sign in</TextLink>}>
      {problem ? (
        <div className="space-y-3 text-sm">
          <ErrorNote>{problem}</ErrorNote>
          <TextLink href="/forgot-password">Ask for a new link</TextLink>
        </div>
      ) : token === undefined ? (
        <Loading />
      ) : (
        <Form
          submit="Save and sign in"
          onSubmit={async (form) => {
            const password = String(form.get('password') ?? '');
            if (password.length < 10) return 'Choose a password of at least 10 characters.';
            const { data, error, response } = await api.POST('/v1/auth/reset-password', { body: { token, password } });
            if (response.status === 404) {
              forget();
              setDead(errorMessage(error));
              return;
            }
            if (!data) return errorMessage(error, 'Could not save the password');
            forget();
            router.replace(homeOf(data));
          }}
        >
          <Field
            label="New password"
            name="password"
            type="password"
            autoComplete="new-password"
            required
            minLength={10}
            maxLength={200}
            hint="10 characters or more. You are signed out everywhere else."
          />
        </Form>
      )}
    </AccountPage>
  );
}
