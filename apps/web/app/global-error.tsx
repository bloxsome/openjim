'use client';

import { cssVariables } from '@openjim/ui';
import { Failure } from '@/components/failure';
import './globals.css';

/** For an error in the root layout itself. It stands in for that layout, so it brings its own document and styles. */
export default function GlobalErrorPage({ retry }: { retry: () => void }) {
  return (
    <html lang="en">
      <head>
        <title>OpenJim</title>
        <style>{`:root { ${cssVariables()} }`}</style>
      </head>
      <body className="min-h-screen px-4 antialiased">
        <Failure retry={retry} />
      </body>
    </html>
  );
}
