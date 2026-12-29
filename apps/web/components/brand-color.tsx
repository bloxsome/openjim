'use client';

import { colors, parseHex, tokens, type Scheme } from '@openjim/ui';
import { useState, type CSSProperties } from 'react';
import { api, failure } from '@/lib/api';
import { useStaff } from '@/lib/session';
import { Field, Form } from '@/app/ui';

const PREVIEWS: Array<{ scheme: Scheme; label: string }> = [
  { scheme: 'light', label: 'On a light screen' },
  { scheme: 'dark', label: 'On a dark screen' },
];

/** The gym's own color on its pages, shown on what it colors before it is saved. */
export function BrandColorForm() {
  const { org, orgId, reloadMe } = useStaff();
  const [draft, setDraft] = useState(org.brandColor ?? '');
  const [saved, setSaved] = useState(false);
  const color = parseHex(draft);
  const change = (value: string) => {
    setSaved(false);
    setDraft(value);
  };

  return (
    <div className="space-y-4">
      <Form
        submit="Save color"
        onSubmit={async () => {
          setSaved(false);
          if (draft.trim() && !color) return 'Enter the color as # and three or six digits, such as #0f766e. Leave it empty for the default.';
          const result = await api.PATCH('/v1/orgs/{orgId}', { params: { path: { orgId } }, body: { brandColor: color } });
          const message = failure(result, 'Could not save the color');
          if (message) return message;
          await reloadMe();
          setSaved(true);
        }}
      >
        <div className="flex items-end gap-3">
          <div className="min-w-0 flex-1 sm:max-w-xs">
            <Field label="Brand color" name="brandColor" maxLength={7} autoComplete="off" spellCheck={false} placeholder="Default" value={draft} onChange={(event) => change(event.target.value)} />
          </div>
          <input
            type="color"
            aria-label="Pick the brand color"
            value={color ?? tokens.color.brand}
            onChange={(event) => change(event.target.value)}
            className="h-10 w-14 shrink-0 cursor-pointer rounded-md border border-border-strong bg-surface p-1 coarse:h-11"
          />
        </div>
        <p className="text-sm text-muted">
          For the staff console, the member area, the mobile app and your public pages, such as the join and booking links. Leave it empty for the default. Where it would be hard to
          read as text, a darker or lighter shade is used.
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          {PREVIEWS.map(({ scheme, label }) => (
            <Preview key={scheme} scheme={scheme} label={label} color={color} gym={org.name} />
          ))}
        </div>
      </Form>
      {saved && (
        <p role="status" className="text-sm font-medium text-success">
          Color saved.
        </p>
      )}
    </div>
  );
}

function Preview({ scheme, label, color, gym }: { scheme: Scheme; label: string; color: string | null; gym: string }) {
  const { brand, brandText, brandInk, brandSoft } = colors(scheme, color);
  const style = { '--oj-brand': brand, '--oj-brand-text': brandText, '--oj-brand-ink': brandInk, '--oj-brand-soft': brandSoft } as CSSProperties;
  return (
    <figure data-theme={scheme} data-testid={`brand-preview-${scheme}`} style={style} className="rounded-lg border border-border bg-surface p-4 text-text">
      <figcaption className="text-xs text-muted">{label}</figcaption>
      <p className="mt-2 truncate font-semibold">{gym}</p>
      <div className="mt-3 flex flex-wrap items-center gap-3 text-sm font-semibold">
        <span className="rounded-md bg-brand px-3 py-2 text-brand-text">Button</span>
        <span className="text-brand-ink underline">Link</span>
        <span className="rounded-md bg-brand-soft px-3 py-2 text-brand-ink">Chosen</span>
      </div>
    </figure>
  );
}
