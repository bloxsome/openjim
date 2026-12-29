'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api, failure, type UnsubscribeInfo } from '@/lib/api';
import { AuthFrame } from '@/components/auth-frame';
import { ActionButton, Card, ErrorNote, Loading } from '../ui';

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

type State = { step: 'loading' } | { step: 'invalid' } | { step: 'offline' } | { step: 'ask' | 'already' | 'done'; info: UnsubscribeInfo };

/**
 * Where the link at the end of a marketing message leads. Opening it changes
 * nothing, because mail scanners open every link; only the button does.
 */
export default function UnsubscribePage() {
  const [messageId, setMessageId] = useState('');
  const [state, setState] = useState<State>({ step: 'loading' });

  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('m') ?? '';
    if (!UUID.test(id)) {
      setState({ step: 'invalid' });
      return;
    }
    setMessageId(id);
    api.GET('/v1/public/unsubscribe/{messageId}', { params: { path: { messageId: id } } }).then(
      ({ data, response }) => {
        if (data) setState({ step: data.subscribed ? 'ask' : 'already', info: data });
        else setState(response.status === 404 ? { step: 'invalid' } : { step: 'offline' });
      },
      () => setState({ step: 'offline' }),
    );
  }, []);

  return (
    <AuthFrame gym={'info' in state ? state.info.orgName : undefined} brandColor={'info' in state ? state.info.brandColor : undefined} title="Unsubscribe">
      <Card>
        <Content state={state} messageId={messageId} onDone={(info) => setState({ step: 'done', info })} />
      </Card>
    </AuthFrame>
  );
}

function Content({ state, messageId, onDone }: { state: State; messageId: string; onDone: (info: UnsubscribeInfo) => void }) {
  if (state.step === 'loading') return <Loading />;
  if (state.step === 'offline') return <ErrorNote>Could not check this link right now. Reload the page to try again.</ErrorNote>;
  if (state.step === 'invalid') {
    return (
      <div className="space-y-3 text-sm">
        <ErrorNote>This link is not valid.</ErrorNote>
        <p className="text-muted">Part of it may be missing. Open the link in the message again, or ask the gym to take you off its list.</p>
      </div>
    );
  }

  const { info } = state;
  const kind = info.channel === 'email' ? 'marketing emails' : 'marketing texts';
  const rest = <p className="text-muted">You still get messages about your own bookings, payments and membership.</p>;
  if (state.step === 'ask') {
    return (
      <div className="space-y-4 text-sm">
        <p>
          Stop getting {kind} from <strong>{info.orgName}</strong>?
        </p>
        {rest}
        <ActionButton
          variant="primary"
          small={false}
          busy="Unsubscribing…"
          onAction={async () => {
            const result = await api.POST('/v1/public/unsubscribe/{messageId}', { params: { path: { messageId } } });
            const message = failure(result, 'Could not unsubscribe you');
            if (message) return message;
            onDone(result.data!);
          }}
        >
          Unsubscribe
        </ActionButton>
      </div>
    );
  }
  return (
    <div className="space-y-3 text-sm" role="status">
      <p className="font-semibold">
        {state.step === 'done' ? `You will not get any more ${kind} from ${info.orgName}.` : `You are already unsubscribed from ${kind} from ${info.orgName}.`}
      </p>
      {rest}
      <p className="text-muted">
        Changed your mind? Members can switch them on again on{' '}
        <Link href="/member/profile#messages" className="font-semibold text-brand-ink underline">
          their profile page
        </Link>
        .
      </p>
    </div>
  );
}
