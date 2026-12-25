import { readFromCamera } from '@openjim/checkin-code/camera';
import { useEffect, useRef, useState } from 'react';
import { theme } from '@/lib/theme';
import type { ScannerProps } from './Scanner';
import { Notice } from './ui';

/** The web build reads with the same code as the web console: expo-camera would fetch its decoder from another server. */
export function Scanner({ onRead, active }: ScannerProps) {
  const video = useRef<HTMLVideoElement>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const latest = useRef({ onRead, active });
  latest.current = { onRead, active };

  useEffect(
    () =>
      readFromCamera({
        video: () => video.current,
        facing: 'environment',
        isActive: () => latest.current.active,
        onRead: (value) => latest.current.onRead(value),
        onProblem: setProblem,
      }),
    [],
  );

  if (problem) return <Notice>{problem}</Notice>;
  return <video ref={video} muted playsInline aria-label="Camera" style={{ width: '100%', aspectRatio: 4 / 3, objectFit: 'cover', borderRadius: theme.radius.md, backgroundColor: theme.color.surfaceSunken }} />;
}
