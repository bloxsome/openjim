'use client';

import { useState } from 'react';
import { api, failure, type MessagePreferences, type MyProfile } from '@/lib/api';
import { MemberPushSwitches } from '@/components/push-preferences';
import { fullName, text } from '@/lib/format';
import { useHashScroll, useLoad } from '@/lib/hooks';
import { useMembership } from '@/lib/session';
import { Button, Card, Details, ErrorNote, Field, Form, LinkButton, Loading, Switch } from '../../ui';
import { Waivers } from '../waivers';

/** Who they are to the gym, what it may send them, and what they signed. */
export default function MemberProfilePage() {
  const { orgId, child } = useMembership();
  const profile = useLoad<MyProfile>(() => api.GET('/v1/my/orgs/{orgId}/profile', { params: { path: { orgId } } }), [orgId]);
  useHashScroll(!!(profile.data || profile.error));
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <ErrorNote>{profile.error}</ErrorNote>
      {!profile.data && !profile.error && <Loading />}
      {profile.data && <AboutMe person={profile.data.person} onSaved={profile.set} />}
      <Waivers />
      {!child && <Messages />}
      {!child && <Leave />}
    </div>
  );
}

function Leave() {
  return (
    <Card title="Delete my account">
      <p className="mb-4 text-sm text-muted">Ends your memberships and erases your profile at every gym you belong to. You first see what happens, and nothing is deleted yet.</p>
      <LinkButton href="/delete-account" variant="danger">
        Delete my account
      </LinkButton>
    </Card>
  );
}

function AboutMe({ person, onSaved }: { person: MyProfile['person']; onSaved: (profile: MyProfile) => void }) {
  const { orgId, orgName, child } = useMembership();
  const [editing, setEditing] = useState(false);
  return (
    <Card
      title={child ? `${child.firstName}’s details` : 'My details'}
      actions={
        !editing && (
          <Button small variant="secondary" onClick={() => setEditing(true)}>
            Edit
          </Button>
        )
      }
    >
      {editing ? (
        <Form
          submit="Save"
          onCancel={() => setEditing(false)}
          onSubmit={async (form) => {
            const [firstName, lastName] = [text(form, 'firstName'), text(form, 'lastName')];
            if (!firstName || !lastName) return 'Fill in both names.';
            const result = await api.PATCH('/v1/my/orgs/{orgId}/profile', { params: { path: { orgId } }, body: { firstName, lastName, phone: text(form, 'phone') ?? '' } });
            const message = failure(result, 'Could not save this');
            if (message) return message;
            onSaved(result.data!);
            setEditing(false);
          }}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="First name" name="firstName" required maxLength={80} autoComplete={child ? 'off' : 'given-name'} defaultValue={person.firstName} />
            <Field label="Last name" name="lastName" required maxLength={80} autoComplete={child ? 'off' : 'family-name'} defaultValue={person.lastName} />
            <Field label="Phone" name="phone" type="tel" maxLength={40} autoComplete={child ? 'off' : 'tel'} defaultValue={person.phone ?? ''} />
          </div>
        </Form>
      ) : (
        <Details
          items={[
            ['Name', fullName(person)],
            ['Phone', person.phone || 'Not set'],
            ['Email', person.email ?? 'Not set'],
            ['Gym', orgName],
          ]}
        />
      )}
    </Card>
  );
}

function Messages() {
  const { orgId, orgName } = useMembership();
  const path = { orgId };
  const preferences = useLoad<MessagePreferences>(() => api.GET('/v1/my/orgs/{orgId}/message-preferences', { params: { path } }), [orgId]);
  const save = (body: Partial<MessagePreferences>) => async () => {
    const result = await api.PATCH('/v1/my/orgs/{orgId}/message-preferences', { params: { path }, body });
    const message = failure(result, 'Could not save this');
    if (message) return message;
    preferences.set(result.data!);
  };
  const { data } = preferences;
  return (
    <Card title="Messages from the gym" id="messages">
      <ErrorNote>{preferences.error}</ErrorNote>
      {!data && !preferences.error && <Loading />}
      {data && (
        <div className="space-y-4">
          <Switch
            label="Texts about my bookings and payments"
            hint="Such as a canceled class or a payment that did not go through."
            checked={data.serviceSms}
            onChange={save({ serviceSms: !data.serviceSms })}
          />
          <Switch label="News and offers by email" checked={data.marketingEmail} onChange={save({ marketingEmail: !data.marketingEmail })} />
          <Switch label="News and offers by text" checked={data.marketingSms} onChange={save({ marketingSms: !data.marketingSms })} />
          <p className="text-xs text-muted">
            Emails about your own bookings and payments always come. If you once replied STOP to a text from {orgName}, text START to the same number to
            get texts again.
          </p>
          <MemberPushSwitches />
        </div>
      )}
    </Card>
  );
}
