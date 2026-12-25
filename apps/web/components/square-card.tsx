'use client';

import { useEffect, useRef, useState } from 'react';
import { ActionButton, Button, ErrorNote, Loading, Notice } from '@/app/ui';

/** The parts of Square's Web Payments SDK used here. Its script puts it on `window`; there is no package that contains it. */
interface SquareCardFields {
  attach(target: HTMLElement): Promise<void>;
  tokenize(details: object): Promise<{ status: string; token?: string; errors?: Array<{ message?: string }> }>;
  destroy(): Promise<boolean>;
}
interface SquareSdk {
  payments(applicationId: string, locationId: string): { card(): Promise<SquareCardFields> };
}

declare global {
  interface Window {
    Square?: SquareSdk;
  }
}

const isSandbox = (applicationId: string) => applicationId.startsWith('sandbox-');

const scripts = new Map<string, Promise<SquareSdk>>();

/** Square only allows its form to be loaded from its own servers. The address is fixed here and never taken from the API's answer. */
function loadSdk(sandbox: boolean): Promise<SquareSdk> {
  const src = sandbox ? 'https://sandbox.web.squarecdn.com/v1/square.js' : 'https://web.squarecdn.com/v1/square.js';
  const known = scripts.get(src);
  if (known) return known;
  const loading = new Promise<SquareSdk>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = src;
    script.onload = () => {
      const { Square } = window;
      if (Square) resolve(Square);
      else reject(new Error('Square’s script did not start'));
    };
    script.onerror = () => {
      script.remove();
      reject(new Error('Square’s script did not load'));
    };
    document.head.append(script);
  });
  // So that "Try again" does.
  loading.catch(() => scripts.delete(src));
  scripts.set(src, loading);
  return loading;
}

/**
 * Square's own card fields inside our page. They are frames from Square, so a
 * card number never passes through OpenJim; what comes out is a token that can
 * be stored once.
 */
export function SquareCardForm({
  config,
  staff,
  onToken,
  onCancel,
}: {
  /** What "setup" answered: the gym's application and location at Square, and whose card it is. */
  config: Record<string, string>;
  /** Staff are typing in the card of someone else, which Square wants to know. */
  staff: boolean;
  /** Store the token. Resolves to a message when that failed. */
  onToken: (token: string) => Promise<string | undefined>;
  onCancel: () => void;
}) {
  const { applicationId = '', locationId = '', givenName, familyName, email } = config;
  const box = useRef<HTMLDivElement>(null);
  const [fields, setFields] = useState<SquareCardFields>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    let card: SquareCardFields | undefined;
    // A target of its own for each run: fields that were still opening when the last run ended must not end up in this one.
    const target = document.createElement('div');
    box.current?.append(target);
    setFailed(false);
    void (async () => {
      try {
        const sdk = await loadSdk(isSandbox(applicationId));
        if (!live) return;
        card = await sdk.payments(applicationId, locationId).card();
        if (live) await card.attach(target);
        if (live) setFields(card);
        else await card.destroy();
      } catch {
        if (live) setFailed(true);
      }
    })();
    return () => {
      live = false;
      setFields(undefined);
      target.remove();
      void card?.destroy().catch(() => {});
    };
  }, [applicationId, locationId, attempt]);

  async function save(): Promise<string | undefined> {
    const result = await fields!.tokenize({
      intent: 'STORE',
      customerInitiated: !staff,
      sellerKeyedIn: staff,
      billingContact: { givenName, familyName, email },
    });
    if (result.status === 'OK' && result.token) return onToken(result.token);
    if (result.status === 'Abort' || result.status === 'Cancel') return 'The card check was canceled. Nothing was saved.';
    return result.errors?.map((e) => e.message).filter(Boolean).join(' ') || 'Square did not accept these details. Check them and try again.';
  }

  return (
    <div role="group" aria-label="Add card" className="max-w-md space-y-3 rounded-md border border-border p-3">
      {isSandbox(applicationId) && (
        <Notice tone="warning">
          <strong>Test mode.</strong> This gym is connected to Square’s sandbox. Use one of Square’s test cards; no money moves.
        </Notice>
      )}
      {!fields && !failed && <Loading label="Opening Square’s card form…" />}
      {failed && <ErrorNote>Square’s card form did not open. Check your connection and any content blocker, then try again.</ErrorNote>}
      <div ref={box} />
      <div className="flex flex-wrap items-start gap-2">
        {fields && (
          <ActionButton small={false} variant="primary" busy="Saving…" onAction={save}>
            Save card
          </ActionButton>
        )}
        {failed && <Button onClick={() => setAttempt((n) => n + 1)}>Try again</Button>}
        <Button variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
      </div>
      <p className="text-xs text-muted">
        These fields belong to Square. The card number goes straight there; OpenJim keeps only the brand and the last four digits.
      </p>
    </div>
  );
}
