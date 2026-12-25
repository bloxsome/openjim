'use client';

import { readFromCamera } from '@openjim/checkin-code/camera';
import { useEffect, useRef, useState } from 'react';

/**
 * Readers. Each one yields the text of a code, card or tag and nothing else:
 * what kind of credential it is, and whose, is for the server to say. A new
 * kind of reader therefore needs no change to the screens or the rules.
 */
type OnRead = (value: string) => void;

const MIN_LENGTH = 6;
/** Scanners type far faster than people. A longer pause means that something else is being typed. */
const PAUSE_MS = 300;

/**
 * A barcode scanner or tag reader that acts as a keyboard. Listens to the whole
 * page, so nothing needs the focus; what is typed into a field is left alone.
 * Most readers end with Enter; for those that do not, a pause ends the text.
 */
export function useKeyboardReader(onRead: OnRead, active: boolean) {
  const latest = useRef(onRead);
  latest.current = onRead;
  useEffect(() => {
    if (!active) return;
    let typed = '';
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = () => {
      clearTimeout(timer);
      const value = typed;
      typed = '';
      if (value.length >= MIN_LENGTH) latest.current(value);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.target instanceof Element && event.target.closest('input, textarea, select')) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key === 'Enter' && typed) {
        // The Enter belongs to the scan, not to whichever button has the focus.
        event.preventDefault();
        return finish();
      }
      if (event.key.length !== 1) return;
      typed += event.key;
      clearTimeout(timer);
      timer = setTimeout(finish, PAUSE_MS);
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [active]);
}

/** What the camera sees, read continuously while `active`, in a box styled by `frame`. Without a picture there is no box but a line that says why. */
export function CameraReader({ onRead, active, facing, frame }: { onRead: OnRead; active: boolean; facing: 'user' | 'environment'; frame: string }) {
  const video = useRef<HTMLVideoElement>(null);
  const [problem, setProblem] = useState<string>();
  const latest = useRef({ onRead, active });
  latest.current = { onRead, active };

  useEffect(
    () =>
      readFromCamera({
        video: () => video.current,
        facing,
        isActive: () => latest.current.active,
        onRead: (value) => latest.current.onRead(value),
        onProblem: setProblem,
      }),
    [facing],
  );

  if (problem) return <p className="text-center text-muted">{problem}</p>;
  // Mirrored when it faces the person, so that moving the phone goes the way they expect.
  return (
    <div className={`overflow-hidden ${frame}`}>
      <video ref={video} muted playsInline aria-label="Camera" className={`h-full w-full object-cover ${facing === 'user' ? '-scale-x-100' : ''}`} />
    </div>
  );
}
