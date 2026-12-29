'use client';

import { DELETION_FACTS, endsAt, keptAt } from '@openjim/contracts/deletion';
import { useState } from 'react';
import { AccountHint, homeOf, TextLink } from '@/components/account';
import { AuthFrame } from '@/components/auth-frame';
import { api, failure, type AccountDeletion, type Me } from '@/lib/api';
import { useLoad } from '@/lib/hooks';
import { Button, Card, ErrorNote, Field, Form, LoadError, Loading, Notice } from '../ui';

const TITLE = 'Delete my account';

/** What this browser keeps for the apps: the gym chosen last, a child, a filter. All of it goes. */
function forgetEverything() {
  for (const storage of [window.localStorage, window.sessionStorage]) {
    for (const key of Object.keys(storage)) if (key.startsWith('openjim.')) storage.removeItem(key);
  }
}

/** For everyone with an account: members, staff, and people who belong to no gym any more. So it stands outside both areas. */
export function DeleteAccount() {
  const me = useLoad<Me>(() => api.GET('/v1/me'), []);
  const deletion = useLoad<AccountDeletion>(() => api.GET('/v1/me/deletion'), []);
  const [deleted, setDeleted] = useState(false);

  if (deleted) {
    return (
      <AuthFrame title="Your account is deleted" below={<TextLink href="/login">Go to the sign-in page</TextLink>}>
        <Notice tone="success">
          <p role="status">You are signed out everywhere.{deletion.data?.confirmationEmail && ` One last email to ${me.data?.user.email} confirms it.`}</p>
        </Notice>
      </AuthFrame>
    );
  }

  const { data } = deletion;
  const user = me.data?.user;
  if (!data || !me.data || !user) {
    const error = deletion.error ?? me.error;
    const retry = () => {
      me.reload();
      deletion.reload();
    };
    return <AuthFrame title={TITLE}>{error ? <LoadError error={error} onRetry={retry} /> : <Loading />}</AuthFrame>;
  }

  async function remove(form: FormData) {
    const result = await api.POST('/v1/me/deletion', { body: { password: String(form.get('password')) } });
    const problem = failure(result, 'Could not delete your account');
    if (!problem) {
      forgetEverything();
      setDeleted(true);
      return;
    }
    if (result.response.status === 401) {
      window.location.assign('/login');
      return;
    }
    // Something has changed since the page was opened, so show how things are now.
    if (result.response.status === 409) deletion.reload();
    return problem;
  }

  return (
    <AuthFrame title={TITLE} lead={`You are signed in as ${user.email}.`} wide below={<TextLink href={homeOf(me.data)}>Keep my account</TextLink>}>
      <div className="space-y-6">
        <ErrorNote>{deletion.error}</ErrorNote>
        {data.gyms.map((gym) => (
          <Card key={gym.orgId} title={gym.orgName}>
            <div className="space-y-4">
              {gym.blockers.length > 0 && (
                <Notice tone="warning">
                  <h3 className="font-semibold">To do first</h3>
                  <Lines of={gym.blockers.map((b) => b.message)} />
                </Notice>
              )}
              <Lines title="What ends" of={endsAt(gym)} />
              <Lines title="What the gym keeps" of={keptAt(gym)} none="Nothing with your name." />
            </div>
          </Card>
        ))}
        <Card title="Before you decide">
          <div className="space-y-5">
            <Lines of={DELETION_FACTS} />
            {data.canDelete ? (
              <Form onSubmit={remove} submit={TITLE} busy="Deleting…" variant="danger">
                <AccountHint email={user.email} />
                <Field label="Password" name="password" type="password" autoComplete="current-password" maxLength={200} required />
              </Form>
            ) : (
              <>
                <p className="text-sm">You can delete your account once everything under “To do first” is done.</p>
                <Button variant="secondary" disabled={deletion.loading} onClick={deletion.reload}>
                  Check again
                </Button>
              </>
            )}
          </div>
        </Card>
      </div>
    </AuthFrame>
  );
}

function Lines({ title, of, none }: { title?: string; of: string[]; none?: string }) {
  return (
    <div className="text-sm">
      {title && <h3 className="mb-1 font-semibold">{title}</h3>}
      {of.length === 0 ? (
        <p className="text-muted">{none}</p>
      ) : (
        <ul className="list-disc space-y-1 pl-5">
          {of.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
