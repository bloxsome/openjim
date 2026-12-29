'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api, failure } from '@/lib/api';
import { Card, Field, Form } from '../ui';
import { TextLink } from '@/components/account';
import { AuthFrame } from '@/components/auth-frame';

export default function LoginPage() {
  const router = useRouter();
  const [closed, setClosed] = useState(false);
  useEffect(() => {
    // Unanswered, the link stays: the server refuses by itself.
    void api.GET('/v1/auth/registration').then(({ data }) => setClosed(data?.open === false), () => undefined);
  }, []);

  async function onSubmit(form: FormData) {
    const result = await api.POST('/v1/auth/login', {
      body: { email: String(form.get('email')), password: String(form.get('password')) },
    });
    const problem = failure(result, 'Could not sign in');
    if (problem) return problem;
    const next = new URLSearchParams(window.location.search).get('next') ?? '';
    // Someone who scanned the code at the gym goes on to check in; the code is in the address after the #, which the API never sees.
    if (next === '/check-in') router.replace(`/check-in${window.location.hash}`);
    // A link in a message to a page of the member area leads there. Nothing else is followed, as anyone can write this address.
    else router.replace(/^\/member(\/[a-z]+)?([?#].*)?$/.test(next) ? next : '/');
  }

  return (
    <AuthFrame
      title="Sign in to OpenJim"
      below={
        <dl className="divide-y divide-border border-y border-border">
          <div className="py-3">
            <dt className="font-semibold text-text">Joining a gym as a member?</dt>
            <dd>Use the join link your gym gave you. It makes your account.</dd>
          </div>
          {closed ? null : (
            <div className="py-3">
              <dt className="font-semibold text-text">Running a gym?</dt>
              <dd>
                <TextLink href="/register">Set up your gym</TextLink> to take bookings and payments with OpenJim.
              </dd>
            </div>
          )}
        </dl>
      }
    >
      <Card>
        <Form onSubmit={onSubmit} submit="Sign in" busy="Signing in…">
          <Field label="Email" name="email" type="email" autoComplete="email" required />
          <Field label="Password" name="password" type="password" autoComplete="current-password" required />
          <p className="text-sm">
            <TextLink href="/forgot-password">Forgot password?</TextLink>
          </p>
        </Form>
      </Card>
    </AuthFrame>
  );
}
