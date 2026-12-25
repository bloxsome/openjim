'use client';

import Link from 'next/link';
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ComponentProps,
  type Dispatch,
  type FormEvent,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type SetStateAction,
} from 'react';

const control =
  'mt-1 block w-full rounded-md border border-border-strong bg-surface px-3 py-2 text-base font-normal text-text outline-none focus:border-brand-ink focus:ring-2 focus:ring-brand-ink/30 disabled:bg-background disabled:text-muted [&[readonly]]:bg-background [&[readonly]]:text-muted';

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
      <label htmlFor={id} className="block text-sm font-medium">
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
      <label htmlFor={id} className="block text-sm font-medium">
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
      <label htmlFor={id} className="block text-sm font-medium">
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
      <input type="checkbox" {...props} id={id} aria-describedby={describedBy} className="mt-0.5 h-4 w-4 shrink-0 accent-(--oj-brand)" />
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
        className={`relative mt-0.5 h-5 w-9 shrink-0 rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-ink disabled:cursor-not-allowed disabled:opacity-60 ${
          on ? 'bg-brand' : 'bg-border-strong'
        }`}
      >
        <span className={`absolute top-0.5 left-0.5 h-4 w-4 rounded-full transition-transform ${on ? 'translate-x-4 bg-brand-text' : 'bg-surface'}`} />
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

type Variant = 'primary' | 'secondary' | 'danger' | 'ghost';
const variants: Record<Variant, string> = {
  primary: 'bg-brand text-brand-text hover:opacity-90',
  secondary: 'border border-border bg-surface text-text hover:bg-background',
  danger: 'border border-danger/40 bg-surface text-danger hover:bg-danger-soft',
  ghost: 'text-brand-ink hover:bg-brand-soft',
};

function buttonClass(variant: Variant, small: boolean) {
  return `inline-flex items-center justify-center whitespace-nowrap rounded-md font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-ink disabled:cursor-not-allowed disabled:opacity-50 ${
    small ? 'px-2.5 py-1 text-sm' : 'px-4 py-2'
  } ${variants[variant]}`;
}

type ButtonProps = { children: ReactNode; variant?: Variant; small?: boolean } & ButtonHTMLAttributes<HTMLButtonElement>;

export function Button({ children, variant = 'primary', small = false, type = 'button', ...props }: ButtonProps) {
  return (
    <button type={type} {...props} className={buttonClass(variant, small)}>
      {children}
    </button>
  );
}

export function LinkButton({ href, children, variant = 'secondary', small = false }: { href: string; children: ReactNode; variant?: Variant; small?: boolean }) {
  return (
    <Link href={href} className={buttonClass(variant, small)}>
      {children}
    </Link>
  );
}

export function Card({ title, actions, children, id }: { title?: string; actions?: ReactNode; children: ReactNode; id?: string }) {
  return (
    <section id={id} className="scroll-mt-4 rounded-xl border border-border bg-surface p-4 shadow-sm sm:p-6">
      {(title || actions) && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          {title && <h2 className="text-lg font-semibold">{title}</h2>}
          {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

export function PageHeader({ title, subtitle, actions }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="mb-6 flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <h1 className="text-2xl font-semibold break-words">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-muted">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </header>
  );
}

export function ErrorNote({ children }: { children: ReactNode }) {
  if (!children) return null;
  return (
    <p role="alert" className="rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-danger">
      {children}
    </p>
  );
}

export function Notice({ tone = 'info', children }: { tone?: 'info' | 'warning' | 'success'; children: ReactNode }) {
  const tones = {
    info: 'border-border bg-sunken text-text',
    warning: 'border-warning/30 bg-warning-soft text-warning',
    success: 'border-success/30 bg-success-soft text-success',
  };
  return <div className={`rounded-md border px-3 py-2 text-sm ${tones[tone]}`}>{children}</div>;
}

export type Tone = 'neutral' | 'good' | 'warn' | 'bad' | 'info';
const badgeTones: Record<Tone, string> = {
  neutral: 'bg-sunken text-text',
  good: 'bg-success-soft text-success',
  warn: 'bg-warning-soft text-warning',
  bad: 'bg-danger-soft text-danger',
  info: 'bg-info-soft text-info',
};

export function Badge({ tone = 'neutral', children }: { tone?: Tone; children: ReactNode }) {
  return <span className={`inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ${badgeTones[tone]}`}>{children}</span>;
}

export function EmptyState({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="rounded-lg border border-dashed border-border px-4 py-8 text-center">
      <p className="font-medium">{title}</p>
      {children && <p className="mx-auto mt-1 max-w-md text-sm text-muted">{children}</p>}
      {action && <div className="mt-4 flex justify-center">{action}</div>}
    </div>
  );
}

export function Loading({ label = 'Loading…' }: { label?: string }) {
  return (
    <p role="status" className="py-4 text-sm text-muted">
      {label}
    </p>
  );
}

/**
 * A data table. On a phone each row becomes a stacked block with the column
 * heading above every value (see .oj-table in globals.css), so wide tables and
 * their action buttons never run off the side of the screen.
 */
export function Table({ caption, head, children }: { caption: string; head: ReactNode; children: ReactNode }) {
  const table = useRef<HTMLTableElement>(null);
  // Copy each column heading onto its cells; the stacked phone layout shows it via CSS.
  useEffect(() => {
    const element = table.current;
    if (!element) return;
    const headings = [...element.querySelectorAll('thead th')].map((th) => (th.querySelector('.sr-only') ? '' : (th.textContent ?? '').trim()));
    for (const row of element.querySelectorAll('tbody tr')) {
      [...row.children].forEach((cell, index) => {
        const heading = headings[index];
        if (heading) cell.setAttribute('data-label', heading);
        else cell.removeAttribute('data-label');
      });
    }
  });
  return (
    <div className="sm:overflow-x-auto">
      <table ref={table} className="oj-table w-full border-collapse text-left text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className="border-b border-border text-xs tracking-wide text-muted uppercase">{head}</tr>
        </thead>
        <tbody className="divide-y divide-border">{children}</tbody>
      </table>
    </div>
  );
}

export function Th({ children, className = '' }: { children?: ReactNode; className?: string }) {
  return (
    <th scope="col" className={`px-3 py-2 font-medium ${className}`}>
      {children}
    </th>
  );
}

export function Td({ children, className = '' }: { children?: ReactNode; className?: string }) {
  return <td className={`px-3 py-2.5 align-top ${className}`}>{children}</td>;
}

export function Tabs<T extends string>({
  tabs,
  value,
  onChange,
  label,
}: {
  tabs: ReadonlyArray<{ id: T; label: string }>;
  value: T;
  onChange: (id: T) => void;
  label: string;
}) {
  const list = useRef<HTMLDivElement>(null);
  // On a phone the strip scrolls sideways; a page opened on a later tab must show which one is open.
  useEffect(() => {
    const strip = list.current;
    const tab = strip?.querySelector<HTMLElement>('[aria-selected=true]');
    if (!strip || !tab) return;
    const [box, outer] = [tab.getBoundingClientRect(), strip.getBoundingClientRect()];
    if (box.right > outer.right) strip.scrollLeft += box.right - outer.right;
    else if (box.left < outer.left) strip.scrollLeft -= outer.left - box.left;
  }, [value]);
  return (
    <div ref={list} role="tablist" aria-label={label} className="mb-4 flex gap-1 overflow-x-auto border-b border-border">
      {tabs.map((tab) => (
        <button
          key={tab.id}
          type="button"
          role="tab"
          aria-selected={tab.id === value}
          onClick={() => onChange(tab.id)}
          className={`-mb-px whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium focus-visible:outline-2 focus-visible:outline-brand-ink ${
            tab.id === value ? 'border-brand-ink text-brand-ink' : 'border-transparent text-muted hover:text-text'
          }`}
        >
          {tab.label}
        </button>
      ))}
    </div>
  );
}

/** Counts what is being saved in a dialog. */
const Saving = createContext<Dispatch<SetStateAction<number>> | undefined>(undefined);

/** Keep the dialog around this open while `busy`: closing it would hide how the saving went, and lose the request id that keeps a second try from doing it twice. */
function useHoldDialog(busy: boolean) {
  const setSaving = useContext(Saving);
  useLayoutEffect(() => {
    if (!busy || !setSaving) return;
    setSaving((n) => n + 1);
    return () => setSaving((n) => n - 1);
  }, [busy, setSaving]);
}

/** The open dialogs, the topmost last. */
const dialogs: HTMLDialogElement[] = [];

/** Whatever is behind it is out of reach until it closes: the browser sees to that for a <dialog> shown as modal. */
export function Modal({ title, onClose, children, wide = false }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const titleId = useId();
  const panel = useRef<HTMLDialogElement>(null);
  const [saving, setSaving] = useState(0);
  const latest = useRef({ onClose, saving });
  latest.current = { onClose, saving };

  // Before the first paint, and before the effects of what is inside, which may measure it.
  useLayoutEffect(() => {
    const element = panel.current!;
    const previous = document.activeElement as HTMLElement | null;
    element.showModal();
    dialogs.push(element);
    (element.querySelector<HTMLElement>('input:not([type=hidden]), select, textarea') ?? element).focus();

    const ask = () => {
      if (latest.current.saving === 0) latest.current.onClose();
    };
    // A browser that sees Escape again and again closes a dialog whatever the page says, so it does not get to see the key.
    // Listens to the whole page, because the focus is nowhere once the button that had it is disabled.
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || dialogs.at(-1) !== element) return;
      event.preventDefault();
      // Holding the key down is one press: it must not go on to the dialog below.
      if (!event.repeat) ask();
    };
    // Other ways to close, such as going back on Android. A file field in here has a "cancel" of its own, which bubbles.
    const onCancel = (event: Event) => {
      if (event.target !== element) return;
      event.preventDefault();
      ask();
    };
    const onClosed = (event: Event) => {
      // The event comes late. If the dialog is open by now, it is about an earlier time: in development React runs this effect twice.
      if (event.target !== element || element.open) return;
      // Closed without asking. The page decides whether it is over.
      element.showModal();
      ask();
    };
    document.addEventListener('keydown', onKey);
    element.addEventListener('cancel', onCancel);
    element.addEventListener('close', onClosed);
    return () => {
      document.removeEventListener('keydown', onKey);
      element.removeEventListener('cancel', onCancel);
      element.removeEventListener('close', onClosed);
      dialogs.splice(dialogs.indexOf(element), 1);
      element.close();
      previous?.focus?.();
    };
  }, []);

  return (
    <dialog
      ref={panel}
      aria-labelledby={titleId}
      tabIndex={-1}
      className={`m-auto mb-0 max-h-[92vh] w-full max-w-none overflow-y-auto rounded-t-xl border border-border bg-surface p-5 text-text shadow-lg outline-none backdrop:bg-overlay sm:mb-auto sm:w-[calc(100%-2rem)] sm:rounded-xl ${
        wide ? 'sm:max-w-2xl' : 'sm:max-w-lg'
      }`}
    >
      <div className="mb-4 flex items-start justify-between gap-4">
        <h2 id={titleId} className="text-lg font-semibold">
          {title}
        </h2>
        <button
          type="button"
          onClick={onClose}
          disabled={saving > 0}
          aria-label="Close"
          className="rounded-md px-2 text-xl leading-none text-muted hover:bg-background disabled:cursor-not-allowed disabled:opacity-50"
        >
          ×
        </button>
      </div>
      <Saving value={setSaving}>{children}</Saving>
    </dialog>
  );
}

const OFFLINE = 'Could not reach the server. Check your connection and try again.';

/**
 * A form that owns its saving state: the submit button is disabled while the
 * request runs and the error (validation or the API's message) shows next to it.
 * `onSubmit` resolves to an error message, or to nothing on success.
 */
export function Form({
  onSubmit,
  submit,
  busy: busyLabel,
  onCancel,
  children,
  className = 'space-y-4',
  variant = 'primary',
  resetOnSuccess = false,
  inline = false,
  disabled = false,
}: {
  onSubmit: (form: FormData, element: HTMLFormElement) => Promise<string | undefined | void>;
  submit: string;
  busy?: string;
  onCancel?: () => void;
  children: ReactNode;
  className?: string;
  variant?: Variant;
  resetOnSuccess?: boolean;
  /** Put the button on the same grid as the fields instead of on its own row. */
  inline?: boolean;
  /** Cannot be sent yet; the page says what is missing. */
  disabled?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  useHoldDialog(busy);
  const [error, setError] = useState<string>();
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  async function handle(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    event.stopPropagation();
    if (busy) return;
    const element = event.currentTarget;
    setBusy(true);
    setError(undefined);
    let message: string | undefined | void;
    try {
      message = await onSubmit(new FormData(element), element);
    } catch {
      message = OFFLINE;
    }
    if (!mounted.current) return;
    setBusy(false);
    if (message) setError(message);
    else if (resetOnSuccess) element.reset();
  }

  const buttons = (
    <>
      <Button type="submit" variant={variant} disabled={busy || disabled}>
        {busy ? (busyLabel ?? 'Saving…') : submit}
      </Button>
      {onCancel && (
        <Button variant="secondary" onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
      )}
    </>
  );

  return (
    <form onSubmit={handle} className={className} noValidate={false}>
      {children}
      {inline ? buttons : null}
      {error && (
        <div className={inline ? 'col-span-full' : ''}>
          <ErrorNote>{error}</ErrorNote>
        </div>
      )}
      {!inline && <div className="flex flex-wrap gap-2">{buttons}</div>}
    </form>
  );
}

/**
 * A button for a one-click action. Disabled while it runs; shows the API's
 * error under itself. With `confirm`, asks first in a dialog.
 */
export function ActionButton({
  onAction,
  children,
  busy: busyLabel,
  confirm,
  variant = 'secondary',
  small = true,
  disabled = false,
}: {
  onAction: () => Promise<string | undefined | void>;
  children: ReactNode;
  busy?: string;
  confirm?: { title: string; body: ReactNode; action: string };
  variant?: Variant;
  small?: boolean;
  disabled?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  useHoldDialog(busy);
  const [error, setError] = useState<string>();
  const [asking, setAsking] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  async function run() {
    setBusy(true);
    setError(undefined);
    let message: string | undefined | void;
    try {
      message = await onAction();
    } catch {
      message = OFFLINE;
    }
    if (!mounted.current) return;
    setBusy(false);
    if (message) setError(message);
    else setAsking(false);
  }

  return (
    <span className="inline-flex max-w-xs flex-col items-start gap-1">
      <Button variant={variant} small={small} disabled={busy || disabled} onClick={() => (confirm ? (setError(undefined), setAsking(true)) : void run())}>
        {busy && !confirm ? (busyLabel ?? 'Working…') : children}
      </Button>
      {error && !asking && (
        <span role="alert" className="text-xs whitespace-normal text-danger">
          {error}
        </span>
      )}
      {asking && confirm && (
        <Modal title={confirm.title} onClose={() => !busy && setAsking(false)}>
          <div className="space-y-4">
            <div className="text-sm whitespace-normal">{confirm.body}</div>
            <ErrorNote>{error}</ErrorNote>
            <div className="flex flex-wrap gap-2">
              <Button variant={variant === 'danger' ? 'danger' : 'primary'} disabled={busy} onClick={() => void run()}>
                {busy ? (busyLabel ?? 'Working…') : confirm.action}
              </Button>
              <Button variant="secondary" disabled={busy} onClick={() => setAsking(false)}>
                Keep as is
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </span>
  );
}

/** Definition list for read-only details. */
export function Details({ items }: { items: Array<[string, ReactNode]> }) {
  return (
    <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-sm">
      {items.map(([term, value]) => (
        <div key={term} className="min-w-0">
          <dt className="text-xs tracking-wide text-muted uppercase">{term}</dt>
          <dd className="mt-0.5 break-words">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** A load that failed, with a way to try once more. */
export function LoadError({ error, onRetry }: { error: string | undefined; onRetry: () => void }) {
  if (!error) return null;
  return (
    <div className="space-y-2">
      <ErrorNote>{error}</ErrorNote>
      <Button small variant="secondary" onClick={onRetry}>
        Try again
      </Button>
    </div>
  );
}

/** An address to pass on by hand. Browsers offer the clipboard only on https and localhost, so the text can also be selected with one click. */
export function CopyLine({ value, testId, copyLabel = 'Copy' }: { value: string; testId?: string; copyLabel?: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  return (
    <div className="flex flex-wrap items-center gap-2">
      <code data-testid={testId} className="rounded-md border border-border bg-background px-3 py-2 font-mono text-sm break-all select-all">
        {value}
      </code>
      <Button
        variant="secondary"
        small
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(value);
            setState('copied');
          } catch {
            setState('failed');
          }
        }}
      >
        {state === 'copied' ? 'Copied' : copyLabel}
      </Button>
      {state === 'failed' && (
        <span role="alert" className="text-xs text-danger">
          The browser did not allow copying. Select the text and copy it yourself.
        </span>
      )}
    </div>
  );
}
