'use client';

import { useRouter } from 'next/navigation';
import { api, failure } from '@/lib/api';
import { Card, Field, Form } from '../ui';
import { TextLink } from '@/components/account';
import { AuthFrame } from '@/components/auth-frame';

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
    <AuthFrame
      title="Set up your gym"
      lead="For owners and managers. You get the staff console, and a join link to give your members."
      below={
        <>
          <p>
            Already set up? <TextLink href="/login">Sign in</TextLink>
          </p>
          <p>Joining a gym as a member? Use the join link your gym gave you instead.</p>
        </>
      }
    >
      <Card>
        <Form onSubmit={onSubmit} submit="Create account" busy="Creating…">
          <Field label="Gym name" name="orgName" required maxLength={120} />
          <Field label="Your name" name="name" autoComplete="name" required maxLength={120} />
          <Field label="Email" name="email" type="email" autoComplete="email" required />
          <Field label="Password (10 characters or more)" name="password" type="password" autoComplete="new-password" required minLength={10} />
        </Form>
      </Card>
    </AuthFrame>
  );
}
