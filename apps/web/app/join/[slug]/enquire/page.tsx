'use client';

import { useParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { api, failure, type EnquiryForm } from '@/lib/api';
import { text } from '@/lib/format';
import { useLoad } from '@/lib/hooks';
import { Card, Checkbox, ErrorNote, Field, Form, Loading, Notice, Textarea } from '../../../ui';
import { SourceFooter } from '../../../../components/source-link';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const optional = (mode: string, label: string) => (mode === 'required' ? label : `${label} (optional)`);

/** A gym's enquiry form, as a page of its own or, with ?embed=1, in a frame on the gym's website (see embed.js). */
export default function EnquirePage() {
  const { slug } = useParams<{ slug: string }>();
  const [embedded, setEmbedded] = useState(false);
  const [sent, setSent] = useState(false);
  const content = useRef<HTMLElement>(null);
  const receivedAt = useRef(0);
  const form = useLoad<EnquiryForm>(async () => {
    const result = await api.GET('/v1/public/orgs/{slug}/enquiry-form', { params: { path: { slug } } });
    receivedAt.current = Date.now();
    return result;
  }, [slug]);

  useEffect(() => {
    const element = content.current;
    if (!element || !new URLSearchParams(window.location.search).has('embed') || window.parent === window) return;
    setEmbedded(true);
    const observer = new ResizeObserver(() => window.parent.postMessage({ openjimHeight: element.getBoundingClientRect().height }, '*'));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const { data } = form;
  let body;
  if (form.error && !data) {
    body = (
      <div className="space-y-3">
        <ErrorNote>{form.error}</ErrorNote>
        <p className="text-sm text-muted">Please contact the gym directly.</p>
      </div>
    );
  } else if (!data) body = <Loading />;
  else if (sent) {
    body = (
      <div role="status">
        <Notice tone="success">
          <p className="font-medium">Thank you. {data.gym.name} has your message.</p>
          <p className="mt-1">{data.trial ? 'Check your email: if this is your first time here, it has a link to choose a free class.' : 'You will get an email to confirm it.'}</p>
        </Notice>
      </div>
    );
  } else {
    body = (
      <Form
        submit="Send"
        busy="Sending…"
        onSubmit={async (fields) => {
          // The server takes a form sent sooner for a bot's. Browsers that fill in every field at once can be that fast.
          await wait(receivedAt.current + data.minSeconds * 1000 + 250 - Date.now());
          const query = new URLSearchParams(window.location.search);
          const result = await api.POST('/v1/public/orgs/{slug}/enquiries', {
            params: { path: { slug } },
            body: {
              token: data.token,
              firstName: text(fields, 'firstName') ?? '',
              lastName: text(fields, 'lastName') ?? '',
              email: text(fields, 'email') ?? '',
              phone: text(fields, 'phone'),
              message: text(fields, 'message'),
              marketingOptIn: fields.get('marketingOptIn') !== null,
              source: query.get('utm_source')?.slice(0, 500),
              medium: query.get('utm_medium')?.slice(0, 500),
              campaign: query.get('utm_campaign')?.slice(0, 500),
              term: query.get('utm_term')?.slice(0, 500),
              content: query.get('utm_content')?.slice(0, 500),
              referrer: (query.get('referrer') ?? document.referrer).slice(0, 2000) || undefined,
              website: text(fields, 'website'),
            },
          });
          const message = failure(result, 'Could not send the form');
          if (!message) return setSent(true);
          if (result.response.status !== 409) return message;
          // The page was open for a day. What has been typed stays; only the token is replaced.
          form.reload();
          return 'This form had been open for too long. It is ready again: press Send once more.';
        }}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="First name" name="firstName" required maxLength={60} autoComplete="given-name" />
          <Field label="Last name" name="lastName" required maxLength={60} autoComplete="family-name" />
        </div>
        <Field label="Email" name="email" type="email" required maxLength={254} autoComplete="email" />
        {data.phone !== 'off' && (
          <Field label={optional(data.phone, 'Phone')} name="phone" type="tel" required={data.phone === 'required'} maxLength={40} autoComplete="tel" />
        )}
        {data.message !== 'off' && (
          <Textarea label={optional(data.message, 'What would you like to know?')} name="message" rows={4} required={data.message === 'required'} maxLength={2000} />
        )}
        <Checkbox name="marketingOptIn" label={`Send me news and offers from ${data.gym.name} by email${data.phone === 'off' ? '' : ' and text'}`} hint="Optional. You can stop them at any time." />
        <div aria-hidden className="absolute -left-[9999px] h-px w-px overflow-hidden">
          <label>
            Leave this empty
            <input name="website" type="text" tabIndex={-1} autoComplete="off" />
          </label>
        </div>
      </Form>
    );
  }

  return (
    <main ref={content} className={embedded ? 'relative p-1' : 'relative mx-auto max-w-md px-4 py-12'}>
      {!embedded && data && (
        <>
          <h1 className="text-2xl font-semibold">Get in touch with {data.gym.name}</h1>
          <p className="mt-1 mb-6 text-sm text-muted">{data.trial ? 'Tell us who you are, and we will send you a link to choose a free class.' : 'Leave your details and we will get back to you.'}</p>
        </>
      )}
      {embedded ? body : <Card>{body}</Card>}
      {!embedded && <SourceFooter />}
    </main>
  );
}
