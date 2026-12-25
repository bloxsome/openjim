'use client';

import { useState } from 'react';
import { AccountPage, TextLink } from '@/components/account';
import { api, failure } from '@/lib/api';
import { text } from '@/lib/format';
import { Field, Form } from '../ui';

export function ForgotPassword() {
  const [sentTo, setSentTo] = useState<string>();
  return (
    <AccountPage title="Forgot your password?" below={<TextLink href="/login">Back to sign in</TextLink>}>
      {sentTo ? (
        <div role="status" className="space-y-3 text-sm">
          <p className="font-semibold break-words">If there is an account for {sentTo}, a link is on its way.</p>
          <p className="text-muted">
            It works once, for one hour. Nothing after a few minutes? Look in your spam folder. If it is not there either, ask your gym: this OpenJim server
            may not be set up to send email.
          </p>
          <button type="button" onClick={() => setSentTo(undefined)} className="font-semibold text-brand-ink underline coarse:py-2">
            Use another email address
          </button>
        </div>
      ) : (
        <Form
          submit="Send me a link"
          busy="Sending…"
          onSubmit={async (form) => {
            const email = text(form, 'email') ?? '';
            const message = failure(await api.POST('/v1/auth/forgot-password', { body: { email } }), 'Could not ask for a link');
            if (message) return message;
            setSentTo(email);
          }}
        >
          <Field label="Email" name="email" type="email" autoComplete="email" required maxLength={254} hint="We email you a link to choose a new password." />
        </Form>
      )}
    </AccountPage>
  );
}
