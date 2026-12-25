'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api, failure, type PublicOrg } from '@/lib/api';
import { text } from '@/lib/format';
import { useLoad } from '@/lib/hooks';
import { Card, Checkbox, ErrorNote, Field, Form, Loading } from '../../ui';
import { SourceFooter } from '../../../components/source-link';

export default function JoinPage() {
  const { slug } = useParams<{ slug: string }>();
  const router = useRouter();
  const [code, setCode] = useState('');
  const [email, setEmail] = useState('');
  const org = useLoad<PublicOrg>(() => api.GET('/v1/public/orgs/{slug}', { params: { path: { slug } } }), [slug]);

  // An invite link carries the code and the email address it was made for.
  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    setCode(query.get('code') ?? '');
    setEmail(query.get('email') ?? '');
  }, []);

  if (org.error) {
    return (
      <main className="mx-auto max-w-sm space-y-4 px-4 py-16">
        <h1 className="text-2xl font-semibold">Join link not found</h1>
        <ErrorNote>{org.error}</ErrorNote>
        <p className="text-sm text-muted">Check the link with your gym. If you already have an account, you can sign in instead.</p>
        <Link href="/login" className="text-brand-ink underline">
          Sign in
        </Link>
      </main>
    );
  }
  if (!org.data) {
    return (
      <main className="mx-auto max-w-sm px-4 py-16">
        <Loading />
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-md px-4 py-12">
      <p className="text-sm font-medium tracking-wide text-muted uppercase">Become a member</p>
      <h1 className="mb-6 text-2xl font-semibold">Join {org.data.name}</h1>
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
          <Field
            label="Invite code (optional)"
            name="inviteCode"
            maxLength={200}
            autoComplete="off"
            value={code}
            onChange={(event) => setCode(event.target.value)}
            hint="Only needed if the gym already set up a profile for you and gave you a code."
          />
          <Checkbox
            name="marketingOptIn"
            label={`Send me news and offers from ${org.data.name} by email and text`}
            hint="Optional. You can change this at any time on your member page."
          />
        </Form>
      </Card>
      <p className="mt-4 text-sm text-muted">
        Already joined?{' '}
        <Link href="/login" className="text-brand-ink underline">
          Sign in
        </Link>
      </p>
      <SourceFooter />
    </main>
  );
}
