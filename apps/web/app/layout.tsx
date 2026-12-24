import { cssVariables } from '@openjim/ui';
import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import './globals.css';

export const metadata: Metadata = {
  title: 'OpenJim',
  description: 'Open-source gym management',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        <style>{`:root { ${cssVariables()} }`}</style>
      </head>
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  );
}
