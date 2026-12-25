'use client';

import { Failure } from '@/components/failure';

export default function ErrorPage({ retry }: { retry: () => void }) {
  return (
    <main className="px-4">
      <Failure retry={retry} />
    </main>
  );
}
