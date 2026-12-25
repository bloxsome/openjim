'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { api, failure } from '@/lib/api';
import { Card, Field, Form } from '../ui';
import { SourceFooter } from '../../components/source-link';

export default function RegisterPage() {
  const router = useRouter();

  async function onSubmit(form: FormData) {
    const result = await api.POST('/v1/auth/register', {
      body: {
        orgName: String(form.get('orgName')),
        name: String(form.get('name')),
        email: String(form.get('email')),
        password: String(form.get('password')),
        defaultCurrency: 'USD',
      },
    });
    const problem = failure(result, 'Could not create the account');
    if (problem) return problem;
    router.replace('/');
  }

  return (
    <main className="mx-auto max-w-sm px-4 py-16">
      <h1 className="mb-6 text-2xl font-semibold">Set up your gym</h1>
      <Card>
        <Form onSubmit={onSubmit} submit="Create account" busy="Creating…">
          <Field label="Gym name" name="orgName" required maxLength={120} />
          <Field label="Your name" name="name" autoComplete="name" required maxLength={120} />
          <Field label="Email" name="email" type="email" autoComplete="email" required />
          <Field label="Password (10 characters or more)" name="password" type="password" autoComplete="new-password" required minLength={10} />
        </Form>
      </Card>
      <p className="mt-4 text-sm text-muted">
        Already set up?{' '}
        <Link href="/login" className="text-brand-ink underline">
          Sign in
        </Link>
      </p>
      <SourceFooter />
    </main>
  );
}
