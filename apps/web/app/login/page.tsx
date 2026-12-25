'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api, failure } from '@/lib/api';
import { Card, Field, Form } from '../ui';
import { SourceFooter } from '../../components/source-link';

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
    // Someone who scanned the code at the gym goes on to check in; the code is in the address after the #, which the API never sees.
    const toCheckin = new URLSearchParams(window.location.search).get('next') === '/check-in';
    router.replace(toCheckin ? `/check-in${window.location.hash}` : '/');
  }

  return (
    <main className="mx-auto max-w-sm px-4 py-16">
      <h1 className="mb-6 text-2xl font-semibold">Sign in to OpenJim</h1>
      <Card>
        <Form onSubmit={onSubmit} submit="Sign in" busy="Signing in…">
          <Field label="Email" name="email" type="email" autoComplete="email" required />
          <Field label="Password" name="password" type="password" autoComplete="current-password" required />
          <p className="text-sm">
            <Link href="/forgot-password" className="text-brand-ink underline">
              Forgot password?
            </Link>
          </p>
        </Form>
      </Card>
      {closed ? null : (
        <p className="mt-4 text-sm text-muted">
          New here?{' '}
          <Link href="/register" className="text-brand-ink underline">
            Set up your gym
          </Link>
        </p>
      )}
      <p className="mt-2 text-sm text-muted">Joining a gym as a member? Use the join link your gym gave you.</p>
      <SourceFooter />
    </main>
  );
}
