'use client';

import { useState } from 'react';
import { api, failure, type PersonInvite, type Role, type StaffInvite, type StaffInviteIssued } from '@/lib/api';
import { formatDate, text } from '@/lib/format';
import { useLoad } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { ActionButton, Badge, Button, CopyLine, Field, Form, LoadError, Loading, Modal, Notice, Select } from '@/app/ui';

/** Whether an invite was emailed, and its link to pass on by hand. The link cannot be shown again later. */
export function InviteLink({ emailed, url, email, name }: { emailed: PersonInvite['emailed']; url: string; email: string; name: string }) {
  return (
    <>
      {emailed.sent ? (
        <Notice tone="success">An email with the link is on its way to {email}.</Notice>
      ) : (
        <Notice tone="warning">
          No email was sent{emailed.detail ? `: ${emailed.detail.replace(/\.$/, '')}` : ''}. Give {name} the link yourself.
        </Notice>
      )}
      <div>
        <p className="font-medium">{emailed.sent ? 'The same link, to pass on yourself if the email does not arrive' : 'Link'}</p>
        <div className="mt-1">
          <CopyLine value={url} testId="invite-link" copyLabel="Copy link" />
        </div>
        <p className="mt-1 text-xs text-muted">Shown only now. Give it to nobody but {name}.</p>
      </div>
    </>
  );
}

/** Staff who were invited and have not accepted yet, and the form to invite someone. */
export function StaffInvites({ roles }: { roles: Role[] }) {
  const { orgId, timezone } = useStaff();
  const path = { orgId };
  const [issued, setIssued] = useState<StaffInviteIssued>();
  const invites = useLoad<StaffInvite[]>(() => api.GET('/v1/orgs/{orgId}/invites', { params: { path } }), [orgId]);
  const roleName = (id: string) => roles.find((r) => r.id === id)?.name ?? 'Unknown role';

  return (
    <div className="mt-4 space-y-6 border-t border-border pt-4">
      <div>
        <h3 className="mb-1 text-sm font-semibold">Invite a staff member</h3>
        <p className="mb-3 text-sm text-muted">They get a link, and have access once they accept it. The link works for 14 days.</p>
        <Form
          submit="Send invite"
          busy="Sending…"
          resetOnSuccess
          className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_12rem_auto] lg:items-end"
          inline
          onSubmit={async (form) => {
            const result = await api.POST('/v1/orgs/{orgId}/invites', {
              params: { path },
              body: { name: text(form, 'name') ?? '', email: text(form, 'email') ?? '', roleId: String(form.get('roleId')) },
            });
            const message = failure(result, 'Could not create the invite');
            if (message) return message;
            setIssued(result.data);
            invites.reload();
          }}
        >
          <Field label="Name" name="name" required maxLength={120} autoComplete="off" />
          <Field label="Email" name="email" type="email" required maxLength={254} autoComplete="off" />
          <Select label="Role" name="roleId" required defaultValue="">
              <option value="">Choose a role</option>
            {roles.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </Select>
        </Form>
      </div>

      <LoadError error={invites.error} onRetry={invites.reload} />
      {!invites.data && !invites.error && <Loading />}
      {invites.data && invites.data.length > 0 && (
        <div>
          <h3 className="text-sm font-semibold">Not accepted yet</h3>
          <ul aria-label="Open invites" className="divide-y divide-border">
            {invites.data.map((invite) => (
              <li key={invite.id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
                <div className="min-w-0">
                  <span className="font-medium">{invite.name}</span> <Badge>{roleName(invite.roleId)}</Badge>
                  <span className="block break-all text-muted">{invite.email}</span>
                  <span className="mt-0.5 block text-xs text-muted">
                    {new Date(invite.expiresAt).getTime() > Date.now() ? `Expires ${formatDate(invite.expiresAt, timezone)}` : <Badge tone="warn">Expired</Badge>}
                  </span>
                </div>
                <span className="flex flex-wrap gap-2">
                  <ActionButton
                    busy="Sending…"
                    onAction={async () => {
                      const result = await api.POST('/v1/orgs/{orgId}/invites/{inviteId}/resend', { params: { path: { orgId, inviteId: invite.id } } });
                      const message = failure(result, 'Could not send the invite again');
                      if (message) return message;
                      setIssued(result.data);
                      invites.reload();
                    }}
                  >
                    Send again
                  </ActionButton>
                  <ActionButton
                    variant="danger"
                    confirm={{ title: `Withdraw the invite for ${invite.name}?`, body: 'The link they were given stops working.', action: 'Withdraw invite' }}
                    onAction={async () => {
                      const result = await api.DELETE('/v1/orgs/{orgId}/invites/{inviteId}', { params: { path: { orgId, inviteId: invite.id } } });
                      const message = failure(result, 'Could not withdraw the invite');
                      if (message) return message;
                      invites.reload();
                    }}
                  >
                    Withdraw
                  </ActionButton>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {issued && (
        <Modal title={`Invite for ${issued.invite.name}`} onClose={() => setIssued(undefined)}>
          <div className="space-y-4 text-sm">
            <InviteLink emailed={issued.emailed} url={issued.url} email={issued.invite.email} name={issued.invite.name} />
            <p className="text-muted">
              With it they join as {roleName(issued.invite.roleId)}. It expires {formatDate(issued.invite.expiresAt, timezone)}, and any earlier link for them no longer works.
            </p>
            <Button onClick={() => setIssued(undefined)}>Done</Button>
          </div>
        </Modal>
      )}
    </div>
  );
}
