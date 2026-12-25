'use client';

import { useId, useState, type ComponentProps, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes } from 'react';
import { OFFLINE } from '@/lib/api';

const control =
  'mt-1.5 block min-h-10 w-full rounded-md border border-border-strong bg-surface px-3 py-2 text-base font-normal text-text outline-none transition-[border-color,box-shadow] duration-150 placeholder:text-muted hover:border-muted focus:border-brand-ink focus:ring-3 focus:ring-brand-ink/25 disabled:border-border disabled:bg-sunken disabled:text-muted coarse:min-h-11 [&[readonly]]:border-border [&[readonly]]:bg-sunken [&[readonly]]:text-muted';

function Hint({ id, children }: { id: string; children?: ReactNode }) {
  if (!children) return null;
  return (
    <p id={id} className="mt-1 text-xs font-normal text-muted">
      {children}
    </p>
  );
}

/** The hint sits outside the label so the control's accessible name is just the label; it is linked with aria-describedby. */
function useFieldIds(givenId: string | undefined, hint: ReactNode) {
  const generated = useId();
  const id = givenId ?? generated;
  const hintId = `${id}-hint`;
  return { id, hintId, describedBy: hint ? hintId : undefined };
}

export function Field({ label, hint, id: givenId, ...props }: { label: string; hint?: ReactNode } & ComponentProps<'input'>) {
  const { id, hintId, describedBy } = useFieldIds(givenId, hint);
  return (
    <div>
      <label htmlFor={id} className="block text-sm font-semibold">
        {label}
      </label>
      <input {...props} id={id} aria-describedby={describedBy} className={control} />
      <Hint id={hintId}>{hint}</Hint>
    </div>
  );
}

export function Select({
  label,
  hint,
  children,
  id: givenId,
  ...props
}: { label: string; hint?: ReactNode; children: ReactNode } & SelectHTMLAttributes<HTMLSelectElement>) {
  const { id, hintId, describedBy } = useFieldIds(givenId, hint);
  return (
    <div>
      <label htmlFor={id} className="block text-sm font-semibold">
        {label}
      </label>
      <select {...props} id={id} aria-describedby={describedBy} className={control}>
        {children}
      </select>
      <Hint id={hintId}>{hint}</Hint>
    </div>
  );
}

export function Textarea({ label, hint, id: givenId, ...props }: { label: string; hint?: ReactNode } & ComponentProps<'textarea'>) {
  const { id, hintId, describedBy } = useFieldIds(givenId, hint);
  return (
    <div>
      <label htmlFor={id} className="block text-sm font-semibold">
        {label}
      </label>
      <textarea {...props} id={id} aria-describedby={describedBy} className={control} />
      <Hint id={hintId}>{hint}</Hint>
    </div>
  );
}

export function Checkbox({ label, hint, id: givenId, ...props }: { label: ReactNode; hint?: ReactNode } & InputHTMLAttributes<HTMLInputElement>) {
  const { id, hintId, describedBy } = useFieldIds(givenId, hint);
  return (
    <div className="flex items-start gap-2 text-sm">
      <input type="checkbox" {...props} id={id} aria-describedby={describedBy} className="mt-0.5 h-4.5 w-4.5 shrink-0 accent-(--oj-brand)" />
      <div>
        <label htmlFor={id} className="font-medium">
          {label}
        </label>
        <Hint id={hintId}>{hint}</Hint>
      </div>
    </div>
  );
}

/**
 * An on/off setting that saves as soon as it is flipped. `onChange` resolves to
 * an error message, or to nothing once `checked` holds the saved value.
 */
export function Switch({
  label,
  hint,
  checked,
  onChange,
  disabled = false,
  hideLabel = false,
}: {
  label: string;
  hint?: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => Promise<string | undefined | void>;
  disabled?: boolean;
  /** For a table or list row that already names the setting. */
  hideLabel?: boolean;
}) {
  const { id, hintId, describedBy } = useFieldIds(undefined, hint);
  const [pending, setPending] = useState<boolean>();
  const [error, setError] = useState<string>();
  const on = pending ?? checked;

  async function flip() {
    setPending(!checked);
    setError(undefined);
    let message: string | undefined | void;
    try {
      message = await onChange(!checked);
    } catch {
      message = OFFLINE;
    }
    setPending(undefined);
    if (message) setError(message);
  }

  return (
    <div className="flex items-start gap-3 text-sm">
      <button
        type="button"
        role="switch"
        id={id}
        aria-checked={on}
        aria-label={label}
        aria-describedby={describedBy}
        disabled={disabled || pending !== undefined}
        onClick={() => void flip()}
        className={`relative mt-0.5 h-6 w-10 shrink-0 rounded-full transition-colors duration-200 disabled:cursor-not-allowed disabled:opacity-60 ${
          on ? 'bg-brand' : 'bg-border-strong'
        }`}
      >
        <span className={`absolute top-0.5 left-0.5 h-5 w-5 rounded-full transition-transform ${on ? 'translate-x-4 bg-brand-text' : 'bg-surface'}`} />
      </button>
      <div className="min-w-0">
        {hideLabel ? (
          <span aria-hidden className="text-muted">
            {on ? 'On' : 'Off'}
          </span>
        ) : (
          <label htmlFor={id} className="font-medium">
            {label}
          </label>
        )}
        <Hint id={hintId}>{hint}</Hint>
        {error && (
          <p role="alert" className="mt-1 text-xs text-danger">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}
