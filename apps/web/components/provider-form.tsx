'use client';

import { useEffect, useState, type ReactNode } from 'react';
import type { MessagingProviderInfo, ProviderInfo } from '@/lib/api';
import { Button, CopyLine, Field, Form, Notice, Select } from '@/app/ui';

type AnyProvider = ProviderInfo | MessagingProviderInfo;

/** Choose the company that does something for the gym, and store the gym's own keys for it. */
export function ProviderForm<P extends AnyProvider>({
  providers,
  active,
  label,
  hint,
  none,
  submit,
  savedText,
  webhook,
  save,
  children,
}: {
  providers: P[];
  /** The one in use, which may no longer be installed on this server. */
  active: string | null;
  label: string;
  hint: string;
  /** What the choice of no provider is called. */
  none: string;
  submit: string;
  savedText: string;
  /** What reaches OpenJim through the webhook address, and what the provider gives in return for it. */
  webhook: Webhook<P>;
  /** Returns what went wrong. */
  save: (body: { provider: string | null; credentials?: Record<string, string> }) => Promise<string | undefined>;
  /** Shown below the choice. */
  children?: (chosen: { id: string; blocked: boolean }) => ReactNode;
}) {
  const [choice, setChoice] = useState(active ?? '');
  const [touched, setTouched] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const [saved, setSaved] = useState(false);
  // Bumped after every save so the key inputs are thrown away and start empty.
  const [fieldsKey, setFieldsKey] = useState(0);
  // The picker follows the provider in use until the user picks something else.
  useEffect(() => {
    if (!touched) setChoice(active ?? '');
  }, [active, touched]);

  const chosen = providers.find((p) => p.id === choice);
  const needsKeys = !!chosen && chosen.credentialFields.length > 0;
  const blocked = !!chosen && !chosen.connectable;
  const askKeys = needsKeys && !blocked && (!chosen.connected || replacing);
  const unavailable = providers.filter((p) => !p.connectable);

  return (
    <Form
      submit={askKeys ? `${submit} and ${chosen.connected ? 'replace keys' : 'keys'}` : submit}
      onSubmit={async (form) => {
        setSaved(false);
        if (blocked) return `${chosen.displayName} cannot be connected until the server administrator sets SECRETS_KEY.`;
        const credentials: Record<string, string> = {};
        for (const field of askKeys ? chosen.credentialFields : []) {
          const value = String(form.get(`credential.${field.key}`) ?? '').trim();
          if (!value) return `Enter the ${field.label}.`;
          credentials[field.key] = value;
        }
        const message = await save({ provider: choice || null, ...(askKeys ? { credentials } : {}) });
        if (message) return message;
        // The keys are stored now; nothing typed stays in the page.
        setFieldsKey((k) => k + 1);
        setReplacing(false);
        setTouched(false);
        setSaved(true);
      }}
    >
      <div className="max-w-md">
        <Select
          label={label}
          value={choice}
          onChange={(event) => {
            setChoice(event.target.value);
            setTouched(true);
            setReplacing(false);
            setSaved(false);
          }}
          hint={hint}
        >
          <option value="">{none}</option>
          {providers.map((p) => (
            <option key={p.id} value={p.id} disabled={!p.connectable && p.id !== active}>
              {p.displayName}
              {!p.connectable ? ' (unavailable)' : ''}
            </option>
          ))}
          {active && !providers.some((p) => p.id === active) && <option value={active}>{active} (not installed)</option>}
        </Select>
      </div>
      {unavailable.length > 0 && (
        <Notice>
          {unavailable.map((p) => p.displayName).join(', ')} cannot be connected yet: the server administrator must set SECRETS_KEY, which OpenJim uses to
          encrypt each gym’s provider keys.
        </Notice>
      )}
      {needsKeys && !blocked && (
        <ProviderKeys key={`${chosen.id}:${fieldsKey}`} provider={chosen} inUse={chosen.id === active} ask={askKeys} webhook={webhook} onReplace={setReplacing} />
      )}
      {children?.({ id: choice, blocked })}
      {saved && (
        <p role="status" className="text-sm font-medium text-success">
          {savedText}
        </p>
      )}
    </Form>
  );
}

interface Webhook<P> {
  carries: string;
  gives: (provider: P) => string;
  testId: string;
}

/** The keys of one provider: where to register the webhook, and either fields for new keys or word that keys are stored. */
function ProviderKeys<P extends AnyProvider>({
  provider,
  inUse,
  ask,
  webhook,
  onReplace,
}: {
  provider: P;
  /** Whether the gym uses this provider now. */
  inUse: boolean;
  /** Whether keys are to be typed in, as opposed to the stored ones being kept. */
  ask: boolean;
  webhook: Webhook<P>;
  onReplace: (replacing: boolean) => void;
}) {
  return (
    <fieldset className="max-w-md space-y-3 rounded-md border border-border p-3">
      <legend className="px-1 text-sm font-medium">{provider.displayName} keys</legend>
      {provider.webhookUrl && (
        <div>
          <h4 className="text-sm font-medium">Webhook address</h4>
          <p className="mt-1 mb-2 text-sm text-muted">
            {provider.connected
              ? `Must be registered at ${provider.displayName}, or ${webhook.carries} never reach OpenJim.`
              : `First register this address at ${provider.displayName}, so that ${webhook.carries} reach OpenJim. ${webhook.gives(provider)}`}
          </p>
          <CopyLine value={provider.webhookUrl} testId={webhook.testId} />
        </div>
      )}
      {ask ? (
        <>
          <p className="text-sm text-muted">
            {provider.connected ? 'The new keys replace the stored ones. ' : `Enter this gym’s own ${provider.displayName} keys. `}
            They are stored encrypted and can never be shown again, here or anywhere else: keep your own copy.
          </p>
          {provider.credentialFields.map((field) => (
            <Field
              key={field.key}
              label={field.label}
              name={`credential.${field.key}`}
              type={field.secret ? 'password' : 'text'}
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              data-1p-ignore
              data-lpignore="true"
              required
              maxLength={500}
              hint={field.help}
            />
          ))}
          {provider.connected && (
            <Button variant="secondary" small onClick={() => onReplace(false)}>
              Keep the stored keys
            </Button>
          )}
        </>
      ) : (
        <>
          <p className="text-sm">
            Keys for {provider.displayName} are stored for this gym. <span className="text-muted">They are encrypted and cannot be shown.</span>
            {!inUse && ' Save to switch to it with the stored keys.'}
          </p>
          <Button variant="secondary" small onClick={() => onReplace(true)}>
            Replace keys
          </Button>
        </>
      )}
    </fieldset>
  );
}
