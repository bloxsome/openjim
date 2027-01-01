'use client';

import { useParams, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api, failure, type PublicOrg } from '@/lib/api';
import { text } from '@/lib/format';
import { useLoad } from '@/lib/hooks';
import { Card, Checkbox, ErrorNote, Field, Form, Loading } from '../../ui';
import { TextLink } from '@/components/account';
import { AuthFrame } from '@/components/auth-frame';

export default function JoinPage() {
  const { slug } = useParams<{ slug: string }>();
  const router = useRouter();
  const [code, setCode] = useState('');
  const [email, setEmail] = useState('');
  // Few people have a code, so the field waits behind a link unless the address brought one.
  const [askCode, setAskCode] = useState(false);
  const [openedCode, setOpenedCode] = useState(false);
  const org = useLoad<PublicOrg>(() => api.GET('/v1/public/orgs/{slug}', { params: { path: { slug } } }), [slug]);

  // An invite link carries the code and the email address it was made for.
  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    setCode(query.get('code') ?? '');
    setAskCode(query.has('code'));
    setEmail(query.get('email') ?? '');
  }, []);

  if (org.error) {
    return (
      <AuthFrame title="Join link not found">
        <div className="space-y-4">
          <ErrorNote>{org.error}</ErrorNote>
          <p className="text-sm text-muted">Check the link with your gym. If you already have an account, you can sign in instead.</p>
          <TextLink href="/login">Sign in</TextLink>
        </div>
      </AuthFrame>
    );
  }
  if (!org.data) {
    return (
      <AuthFrame title="Join your gym">
        <Loading askAhead={`/v1/public/orgs/${slug}`} />
      </AuthFrame>
    );
  }

  return (
    <AuthFrame
      gym={org.data.name}
      title={`Join ${org.data.name}`}
      lead="Make your member account to book classes and check in."
      below={
        <p>
          Already joined? <TextLink href="/login">Sign in</TextLink>
        </p>
      }
    >
      <Card>
        <Form
          submit={`Join ${org.data.name}`}
          busy="Joining…"
          onSubmit={async (form) => {
            const password = String(form.get('password') ?? '');
            if (password.length < 10) return 'Choose a password of at least 10 characters.';
            const inviteCode = text(form, 'inviteCode');
            const result = await api.POST('/v1/public/orgs/{slug}/join', {
              params: { path: { slug } },
              body: {
                firstName: text(form, 'firstName') ?? '',
                lastName: text(form, 'lastName') ?? '',
                email: text(form, 'email') ?? '',
                password,
                ...(inviteCode ? { inviteCode } : {}),
                ...(form.get('marketingOptIn') ? { marketingOptIn: true } : {}),
              },
            });
            const message = failure(result, 'Could not join');
            if (message) return message;
            router.replace('/member');
          }}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="First name" name="firstName" required maxLength={80} autoComplete="given-name" />
            <Field label="Last name" name="lastName" required maxLength={80} autoComplete="family-name" />
          </div>
          <Field
            label="Email"
            name="email"
            type="email"
            required
            maxLength={254}
            autoComplete="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
          <Field
            label="Password"
            name="password"
            type="password"
            required
            minLength={10}
            maxLength={200}
            autoComplete="new-password"
            hint="10 characters or more. If you already have an OpenJim account, use its password."
          />
          {askCode ? (
            <Field
              label="Invite code (optional)"
              name="inviteCode"
              maxLength={200}
              autoComplete="off"
              autoFocus={openedCode}
              value={code}
              onChange={(event) => setCode(event.target.value)}
              hint="Only needed if the gym already set up a profile for you and gave you a code."
            />
          ) : (
            <p className="text-sm">
              <button type="button" onClick={() => (setOpenedCode(true), setAskCode(true))} className="font-semibold text-brand-ink underline coarse:py-2">
                I have an invite code
              </button>
            </p>
          )}
          <Checkbox
            name="marketingOptIn"
            label={`Send me news and offers from ${org.data.name} by email and text`}
            hint="Optional. You can change this at any time on your member page."
          />
        </Form>
      </Card>
    </AuthFrame>
  );
}
