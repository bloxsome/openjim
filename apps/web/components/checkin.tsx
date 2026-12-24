'use client';

import { useState } from 'react';
import { api, errorMessage, type Body, type Checkin } from '@/lib/api';
import { text } from '@/lib/format';
import { useStaff } from '@/lib/session';
import { Button, Field, Form, Modal } from '@/app/ui';

export const problemWords: Record<Checkin['problems'][number], string> = {
  not_booked: 'Not booked',
  waiver_required: 'Waiver not signed',
  no_membership: 'No membership',
  no_credits: 'No credits left',
  past_due: 'Payment past due',
};

type Target = Omit<Body<'/v1/orgs/{orgId}/checkins', 'post'>, 'override' | 'reason' | 'method'>;
type Refusal = { code: string; message: string };

/** Checks someone in as staff. When the gym's rules refuse, shows why and offers to set them aside with a reason. */
export function CheckInButton({
  target,
  name,
  onDone,
  children = 'Check in',
  small = true,
}: {
  target: Target;
  /** Who is checked in, for the dialog. */
  name: string;
  onDone: (result: { checkin: Checkin; repeated: boolean }) => void;
  children?: string;
  small?: boolean;
}) {
  const { orgId } = useStaff();
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<Refusal>();
  const [asking, setAsking] = useState(false);
  const overridable = refusal !== undefined && refusal.code in problemWords;

  async function checkIn(reason?: string): Promise<string | undefined> {
    const { data, error, response } = await api.POST('/v1/orgs/{orgId}/checkins', {
      params: { path: { orgId } },
      body: { ...target, method: 'staff', override: reason !== undefined, ...(reason === undefined ? {} : { reason }) },
    });
    if (data) {
      setRefusal(undefined);
      setAsking(false);
      onDone({ checkin: data, repeated: response.status === 200 });
      return undefined;
    }
    const message = errorMessage(error, 'Could not check in');
    if (reason === undefined) setRefusal({ code: (error as { error?: { code?: string } })?.error?.code ?? '', message });
    return message;
  }

  return (
    <span className="inline-flex max-w-xs flex-col items-start gap-1">
      <Button
        small={small}
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setRefusal(undefined);
          await checkIn().catch(() => setRefusal({ code: '', message: 'Could not reach the server. Check your connection and try again.' }));
          setBusy(false);
        }}
      >
        {busy ? 'Checking in…' : children}
      </Button>
      {refusal && !asking && (
        <span role="alert" className="text-xs whitespace-normal text-danger">
          {refusal.message}
        </span>
      )}
      {overridable && !asking && (
        <Button small variant="secondary" onClick={() => setAsking(true)}>
          Check in anyway
        </Button>
      )}
      {asking && refusal && (
        <Modal title={`Check in ${name} anyway?`} onClose={() => setAsking(false)}>
          <Form submit="Check in anyway" busy="Checking in…" onCancel={() => setAsking(false)} onSubmit={(form) => checkIn(text(form, 'reason') ?? '')}>
            <p className="text-sm">{refusal.message}.</p>
            {refusal.code === 'not_booked' && (
              <p className="text-sm text-muted">They get a spot even if the class is full or has started, and no credit is taken.</p>
            )}
            <Field label="Reason" name="reason" required minLength={3} maxLength={200} autoComplete="off" hint="Kept with the check-in, for staff to see." />
          </Form>
        </Modal>
      )}
    </span>
  );
}
