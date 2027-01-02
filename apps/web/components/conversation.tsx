import type { ReactNode } from 'react';
import { flushSync } from 'react-dom';
import type { ReplyChannel } from '@/lib/api';
import { Button, Notice } from '@/app/ui';

export const inboxChannels: Record<ReplyChannel['channel'], string> = { app: 'In the app', sms: 'Text', email: 'Email' };

/** What someone wrote, on the side of whoever reads it (`mine`) or on the other. */
export function Bubble({ mine, subject, children }: { mine: boolean; subject?: string | null; children: ReactNode }) {
  return (
    <div className={`max-w-[88%] rounded-2xl px-4 py-2.5 text-sm sm:max-w-[75%] ${mine ? 'rounded-br-sm bg-brand-soft' : 'rounded-bl-sm bg-sunken'}`}>
      {subject && <p className="mb-1 font-semibold break-words">{subject}</p>}
      {children}
    </div>
  );
}

/**
 * An earlier try arrived although nobody heard of it, and since then something was changed. Sending the rest is left to a
 * button of its own: it would be a second message to the same person. Stands in the form it is about: `onAgain` readies that
 * for another message, and then it is sent.
 */
export function AlreadyArrived({ what, onAgain, onDiscard }: { what: 'answer' | 'message'; onAgain: () => void; onDiscard: () => void }) {
  return (
    <div role="alert">
      <Notice tone="warning">
        <p>Your earlier try did arrive, with something different in it. It is in the conversation above. Send this as another {what} only if it is still needed.</p>
        <div className="mt-2 flex flex-wrap gap-2">
          <Button
            small
            variant="secondary"
            onClick={(event) => {
              const { form } = event.currentTarget;
              flushSync(onAgain);
              form?.requestSubmit();
            }}
          >
            Send as another {what}
          </Button>
          <Button small variant="secondary" onClick={onDiscard}>
            Discard this
          </Button>
        </div>
      </Notice>
    </div>
  );
}
